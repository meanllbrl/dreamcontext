/**
 * One chat that cannot open never takes the server down (field 2026-12-25, 0.50.22: the server died
 * with `Invalid agent slug "*"` and every chat of every project went to "Reconnecting…").
 *
 *  - A child whose owner cannot be told carries the mark `*`. It names no member: it caps nothing
 *    and is watched nowhere, while the members it may stand for still cap it and are followed.
 *  - Any error while a chat opens, at once or later, closes only that connection, with a reason the
 *    pane shows and one log line, and leaves nothing half open.
 *
 * The real upgrade handler and the real `startChatSession`, a stand-in `claude`, a scratch HOME.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync, realpathSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = realpathSync(mkdtempSync(`${tmpdir()}/chat-open-failure-home-`));
  process.env.DREAMCONTEXT_DESKTOP = '1';
});

/** The one place that throws in a test: the opening's stages, early to late. */
const broken = vi.hoisted(() => ({ at: '' }));
const breakAt = vi.hoisted(() => (at: string): void => { if (broken.at === at) throw new Error(`broken at ${at}`); });

const spawned: FakeChild[] = [];
class FakeChild extends EventEmitter {
  stdin = { write: vi.fn(() => true), end: vi.fn(), on: vi.fn() };
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill = vi.fn();
  pid = 4299;
  script = '';
}
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>();
  return {
    ...real,
    spawn: vi.fn((_cmd: string, args: string[]) => {
      const c = new FakeChild();
      c.script = args.join(' ');
      // No file descriptors left: Node hands back a child with no streams and says why a tick later.
      if (broken.at === 'no-descriptors') {
        Object.assign(c, { stdin: undefined, stdout: undefined, stderr: undefined, pid: undefined });
        process.nextTick(() => c.emit('error', new Error('spawn EMFILE')));
      }
      spawned.push(c);
      return c as unknown as import('node:child_process').ChildProcess;
    }),
  };
});
vi.mock('../../src/lib/claude-accounts.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/claude-accounts.js')>();
  return { ...real, listClaudeAccounts: vi.fn(() => []) };
});
vi.mock('../../src/lib/claude-limit-rejections.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/claude-limit-rejections.js')>();
  return { ...real, readAccountRejections: vi.fn(() => ({})) };
});
vi.mock('../../src/lib/claude-usage-probe.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/claude-usage-probe.js')>();
  const probe = vi.fn(async () => ({ status: 'healthy-unmeasured', reason: 'test' }));
  return { ...real, probeAccountUsage: probe, probeAccountForDecision: probe };
});
// Stage 1, the upgrade's own synchronous part; stage 2, the wait before the spawn (async).
vi.mock('../../src/lib/super/delegating.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/super/delegating.js')>();
  return { ...real, membersDelegating: (root: string) => { breakAt('upgrade'); return real.membersDelegating(root); } };
});
vi.mock('../../src/server/orphan-chats.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/server/orphan-chats.js')>();
  return { ...real, awaitTwinsGone: async () => { breakAt('wait'); return true; } };
});
// Stage 3, before the process; 4, right after it; 5, halfway; 6, at the very end (the field crash).
vi.mock('../../src/lib/window-control.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/window-control.js')>();
  return { ...real, mintWindowToken: (o: Parameters<typeof real.mintWindowToken>[0]) => { breakAt('before-spawn'); return real.mintWindowToken(o); } };
});
vi.mock('../../src/server/routes/crew-binding.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/server/routes/crew-binding.js')>();
  return { ...real, openCrewSeat: (...a: Parameters<typeof real.openCrewSeat>) => { breakAt('after-spawn'); return real.openCrewSeat(...a); } };
});
vi.mock('../../src/lib/claude-auth-watch.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/claude-auth-watch.js')>();
  const w = real.claudeAuthWatcher;
  return { ...real, claudeAuthWatcher: { epoch: () => w.epoch(), subscribe: (fn: Parameters<typeof w.subscribe>[0]) => { breakAt('halfway'); return w.subscribe(fn); } } };
});
vi.mock('../../src/lib/agents/level-follow.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/agents/level-follow.js')>();
  return { ...real, onAgentLevel: (fn: Parameters<typeof real.onAgentLevel>[0]) => { breakAt('level-watch'); return real.onAgentLevel(fn); } };
});

const http = (await import('node:http')).default;
const { existsSync, mkdirSync, readFileSync, rmSync } = await import('node:fs');
const { join } = await import('node:path');
const { default: WebSocket } = await import('ws');
const { addVault } = await import('../../src/lib/vaults.js');
const { attachAgentChat, memberCrewDecision, memberCrewPermissionMode, startChatSession } = await import('../../src/server/routes/agent-chat.js');
const { findLiveChat } = await import('../../src/server/routes/agent-chat-live.js');
const { liveCrewSeats } = await import('../../src/server/routes/crew-binding.js');
const { _resetChatRegistry, getChat } = await import('../../src/lib/assistant/chat-registry.js');
const { _resetSuperInbox, noteChildStartFailed } = await import('../../src/lib/super/inbox.js');
const { notifyAgentLevel } = await import('../../src/lib/agents/level-follow.js');
const { createProgram } = await import('../../src/cli/program.js');

const PROJECT = 'open-failure-proj';
let n = 0;
/** A new conversation id per open, so no test meets another's process. */
const newId = (): string => `66666666-7777-4888-8999-${String(++n).padStart(12, '0')}`;
const home = process.env.HOME as string;
const project = join(home, PROJECT);
const root = join(project, '_dream_context');
const logFile = join(home, '.dreamcontext', 'logs', 'window-open.log');
let server: import('node:http').Server;
let port: number;
let cwd: string;

/** What would have ended the real server (Node's default for both). */
const fatal: unknown[] = [];
const onFatal = (e: unknown): void => { fatal.push(e); };
let before: { r: NodeJS.UnhandledRejectionListener[]; e: NodeJS.UncaughtExceptionListener[] };

async function dc(argv: string[]): Promise<void> {
  const spies = (['log', 'error', 'warn'] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
  process.exitCode = undefined;
  try { await createProgram().parseAsync(argv, { from: 'user' }); } finally { for (const s of spies) s.mockRestore(); }
  const code = process.exitCode ?? 0;
  process.exitCode = undefined;
  expect(code).toBe(0);
}

beforeAll(async () => {
  for (const k of ['CLAUDECODE', 'DREAMCONTEXT_AGENT_SELF', 'DREAMCONTEXT_MEMBER_CREW', 'DREAMCONTEXT_AUTOMATION_RUN', 'DREAMCONTEXT_SUPER_CREW', 'DREAMCONTEXT_AGENT_CHAT']) delete process.env[k];
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(join(root, 'core'), { recursive: true });
  addVault(PROJECT, project);
  cwd = process.cwd();
  process.chdir(project);
  for (const slug of ['desk', 'shop']) await dc(['agents', 'create', slug, '--title', slug, '--prompt', 'Keeps it tidy.']);
  server = http.createServer((_req, res) => { res.writeHead(200); res.end('up'); });
  attachAgentChat(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as import('node:net').AddressInfo).port;
  before = { r: process.listeners('unhandledRejection'), e: process.listeners('uncaughtException') };
  process.removeAllListeners('unhandledRejection');
  process.removeAllListeners('uncaughtException');
  process.on('unhandledRejection', onFatal);
  process.on('uncaughtException', onFatal);
});
afterAll(async () => {
  process.off('unhandledRejection', onFatal);
  process.off('uncaughtException', onFatal);
  for (const l of before.r) process.on('unhandledRejection', l);
  for (const l of before.e) process.on('uncaughtException', l);
  process.chdir(cwd);
  await new Promise<void>((r) => server.close(() => r()));
  // A child that could not start is recorded without being awaited. This write queues behind those,
  // so none of them finds the vault deleted and warns while the worker closes (that fails the run).
  await noteChildStartFailed(root, newId(), 'drain');
  rmSync(home, { recursive: true, force: true });
});
beforeEach(async () => {
  broken.at = '';
  fatal.length = 0;
  spawned.length = 0;
  _resetChatRegistry();
  _resetSuperInbox();
  rmSync(logFile, { force: true });
  for (const slug of ['desk', 'shop']) await dc(['agents', 'edit', slug, '--autonomy', 'free']);
});
afterEach(() => {
  broken.at = '';
  for (const c of spawned) { c.emit('exit', 0, null); c.emit('close', 0, null); }
  _resetSuperInbox();
});

interface Opened { ws: import('ws').WebSocket; frames: Array<Record<string, unknown>>; closed: Promise<number>; isClosed: () => boolean }
function open(query: string): Promise<Opened> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/agent/chat?vault=${PROJECT}&${query}`, { headers: { origin: `http://127.0.0.1:${port}` } });
    const frames: Array<Record<string, unknown>> = [];
    let done = false;
    let closedWith: (c: number) => void = () => {};
    const closed = new Promise<number>((r) => { closedWith = r; });
    ws.on('message', (d) => { try { frames.push(JSON.parse(String(d))); } catch { /* a raw line */ } });
    ws.on('close', (code) => { done = true; closedWith(code); });
    ws.on('error', () => { /* the close says it */ });
    ws.on('open', () => resolve({ ws, frames, closed, isClosed: () => done }));
    ws.on('unexpected-response', () => { done = true; closedWith(0); resolve({ ws, frames, closed, isClosed: () => done }); });
  });
}
const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const modeOf = (c: FakeChild): string => /--permission-mode"?\s+"?(\w+)/.exec(c.script)?.[1] ?? '';
const failLines = (): Array<Record<string, unknown>> => (existsSync(logFile) ? readFileSync(logFile, 'utf-8').trim().split('\n') : [])
  .filter((l) => l.includes('chat_open_failed')).map((l) => ({ line: l }));
/** A Super child nobody can tie to one member: no ticket, no record, only the hint. */
const AMBIGUOUS = 'bypass=1&lean=1&memberCrew=desk';

describe('a child whose owner cannot be told', () => {
  it('is what the server decides for it: the mark names nobody, the member caps it', () => {
    expect(memberCrewDecision({ conversation: newId(), hint: 'desk', contextRoot: root })).toEqual({ mark: '*', cap: ['desk'] });
  });

  it('opens, runs at the member\'s level and stays open', async () => {
    await dc(['agents', 'edit', 'desk', '--autonomy', 'balanced']);
    const id = newId();
    const o = await open(`sessionId=${id}&${AMBIGUOUS}`);
    await tick();
    expect(fatal).toEqual([]);
    expect(spawned).toHaveLength(1);
    expect(modeOf(spawned[0])).toBe('auto');
    expect(o.isClosed()).toBe(false);
    expect(findLiveChat(id)).toBeTruthy();
    o.ws.close();
    await o.closed;
  });

  it('follows the member down when its level tightens while it is open', async () => {
    const o = await open(`sessionId=${newId()}&${AMBIGUOUS}`);
    await tick();
    expect(modeOf(spawned[0])).toBe('bypassPermissions');
    await dc(['agents', 'edit', 'desk', '--autonomy', 'balanced']);
    notifyAgentLevel(root, 'desk');
    await vi.waitFor(() => expect(spawned[0].stdin.end).toHaveBeenCalled());
    spawned[0].emit('close', 0, null);
    expect(modeOf(spawned[1])).toBe('auto');
    expect(fatal).toEqual([]);
    o.ws.close();
    await o.closed;
  });
});

/** The limit, the same on the code before this fix (the process was spawned before the throw). */
describe('the permission limit of such a child', () => {
  class FakeWs extends EventEmitter { OPEN = 1; readyState = 1; send = vi.fn(); close = vi.fn(); }
  const start = (bypass: boolean, cap: string[]): string => {
    try {
      startChatSession(new FakeWs() as unknown as import('ws').WebSocket, project, {
        bypass, sessionId: newId(), resumeId: '', model: '', effort: '', mode: 'basic', account: '',
        initialPrompt: '', deferPrompt: false, vault: PROJECT, leanMcp: [], memberCrew: '*', memberCrewCap: cap,
      });
    } catch { /* the old code: spawned, then thrown */ }
    return modeOf(spawned[spawned.length - 1]);
  };

  it.each([
    ['free', 'free', true, 'bypassPermissions'],
    ['balanced', 'free', true, 'auto'],
    ['free', 'balanced', true, 'auto'],
    ['free', 'free', false, 'auto'],
  ])('desk %s, shop %s, pane bypass %s: %s', async (desk, shop, bypass, mode) => {
    await dc(['agents', 'edit', 'desk', '--autonomy', desk]);
    await dc(['agents', 'edit', 'shop', '--autonomy', shop]);
    expect(start(bypass, ['desk', 'shop'])).toBe(mode);
    expect(memberCrewPermissionMode(root, ['*', 'desk', 'shop'], bypass)).toBe(mode);
  });

  it('a member that is gone caps at the narrowest', () => {
    expect(start(true, ['desk', 'nobody'])).toBe('default');
  });
});

describe('an error while one chat opens', () => {
  it.each(['upgrade', 'wait', 'before-spawn', 'after-spawn', 'halfway', 'level-watch'])('%s: only that connection closes, with its reason, and nothing stays half open', async (at) => {
    const other = await open(`sessionId=${newId()}`);
    await tick();
    const otherChild = spawned[0];
    const id = newId();
    const seats = liveCrewSeats().length;

    broken.at = at;
    const o = await open(`sessionId=${id}&${AMBIGUOUS}`);
    await o.closed;
    broken.at = '';
    await tick();

    // The server is up, the reason is said, once in the log.
    expect(fatal).toEqual([]);
    expect(o.frames.filter((f) => f.type === '_meta' && f.subtype === 'error')).toEqual([expect.objectContaining({ code: 'open_failed', message: expect.stringContaining('could not open') })]);
    expect(failLines()).toHaveLength(1);
    expect(JSON.stringify(failLines())).toContain(`broken at ${at}`);
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(200);

    // Nothing half open: no live entry (the reopen below proves the hold), no seat, no registry row still running; the process ended.
    expect(findLiveChat(id)).toBeFalsy();
    expect(liveCrewSeats()).toHaveLength(seats);
    expect(['gone', undefined]).toContain(getChat(id)?.status);
    const child = spawned[1];
    expect(!!child).toBe(!['upgrade', 'wait', 'before-spawn'].includes(at));
    if (child) {
      expect(child.stdin.end).toHaveBeenCalled();
      expect(child.kill).toHaveBeenCalled();
      // A dying process still talks: nobody half built may read it.
      child.stdout.emit('data', Buffer.from('{"type":"result","subtype":"success"}\n'));
      child.emit('error', new Error('late'));
      child.emit('close', null, 'SIGTERM');
    }

    // The other chat never noticed, and the same conversation opens again.
    expect(other.isClosed()).toBe(false);
    expect(otherChild.kill).not.toHaveBeenCalled();
    const again = await open(`sessionId=${id}&${AMBIGUOUS}`);
    await tick();
    expect(again.isClosed()).toBe(false);
    expect(findLiveChat(id)).toBeTruthy();
    expect(fatal).toEqual([]);
    other.ws.close(); again.ws.close();
    await Promise.all([other.closed, again.closed]);
  });

  it('a process that could not even start (no file descriptors left) costs that chat only', async () => {
    broken.at = 'no-descriptors';
    const id = newId();
    const o = await open(`sessionId=${id}&${AMBIGUOUS}`);
    await o.closed;
    await tick();
    expect(fatal).toEqual([]);
    expect(o.frames.some((f) => f.code === 'open_failed')).toBe(true);
    expect(findLiveChat(id)).toBeFalsy();
    expect(failLines()).toHaveLength(1);
  });

  it('a page that may not open chats hears no reason, only a refusal', async () => {
    broken.at = 'upgrade';
    const frames: unknown[] = [];
    const status = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/agent/chat?vault=${PROJECT}&sessionId=${newId()}&${AMBIGUOUS}`, { headers: { origin: 'http://evil.example' } });
      ws.on('message', (d) => frames.push(d));
      ws.on('error', () => { /* the status says it */ });
      ws.on('unexpected-response', (_r, res) => resolve(res.statusCode ?? 0));
      ws.on('open', () => resolve(101));
    });
    expect(status).toBe(403);
    expect(frames).toEqual([]);
  });
});

describe('a chat the server restarts or starts itself', () => {
  it('a respawn in place that cannot open closes that chat with its reason', async () => {
    const o = await open(`sessionId=${newId()}&${AMBIGUOUS}`);
    await tick();
    await dc(['agents', 'edit', 'desk', '--autonomy', 'balanced']);
    notifyAgentLevel(root, 'desk');
    await vi.waitFor(() => expect(spawned[0].stdin.end).toHaveBeenCalled());
    broken.at = 'level-watch';
    expect(() => spawned[0].emit('close', 0, null)).not.toThrow();
    await o.closed;
    expect(o.frames.some((f) => f.code === 'open_failed')).toBe(true);
    expect(spawned[1].kill).toHaveBeenCalled();
    expect(fatal).toEqual([]);
  });

  it('a child started with no window says so at once, not after its 90 s wait', async () => {
    const { startChildHeadless } = await import('../../src/server/headless-child.js');
    broken.at = 'after-spawn';
    const at = Date.now();
    const r = await startChildHeadless({ contextRoot: root, vault: PROJECT, prompt: 'job', mode: 'basic', mcp: [], member: null });
    expect(r).toEqual({ ok: false, why: 'the start failed' });
    expect(Date.now() - at).toBeLessThan(5000);
  });
});
