/**
 * An automatic reopen (`reattach=passive`: a backoff reconnect, a reload restore, the window's
 * adopt-a-running-child sweep) never resumes an ENDED Super child in a new process, nor one a
 * Super end is closing right now (holdChatEnding). Field 2026-12-02: `super end --force` closed the
 * tab, the window's sweep reopened it passively before `endedAt` was written, the fallback resumed
 * it, and the ended child ran on as the owner's chat holding its job. The server refuses with a
 * `dc_meta` error, which the window reads as an end (no reconnect loop). An explicit open (the
 * owner's Resume, `super resume`) is not passive and is untouched.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-ended-revive-home-`);
  process.env.DREAMCONTEXT_DESKTOP = '1';
});

const spawned: FakeChild[] = [];
class FakeChild extends EventEmitter {
  stdin = { write: vi.fn(), end: vi.fn(), on: vi.fn() };
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill = vi.fn();
  pid = 4253;
}
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>();
  return {
    ...real,
    spawn: vi.fn(() => { const c = new FakeChild(); spawned.push(c); return c as unknown as import('node:child_process').ChildProcess; }),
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

const http = (await import('node:http')).default;
const { mkdirSync, rmSync, writeFileSync } = await import('node:fs');
const { join } = await import('node:path');
const { default: WebSocket } = await import('ws');
const { addVault } = await import('../../src/lib/vaults.js');
const { attachAgentChat } = await import('../../src/server/routes/agent-chat.js');
const { holdChatEnding } = await import('../../src/server/routes/agent-chat-live.js');
const { SUPER_STATE_REL, readSuperState, resetSuperIndex } = await import('../../src/lib/super/store.js');
const { emptySuperState } = await import('../../src/lib/super/types.js');
const { _resetChatRegistry } = await import('../../src/lib/assistant/chat-registry.js');
const { _resetSuperInbox } = await import('../../src/lib/super/inbox.js');

const PROJECT = 'revive-proj';
const SUPER = '11111111-2222-4333-8444-555555555555';
const CHILD = '66666666-7777-4888-8999-aaaaaaaaaaaa';
let dir: string;
let project: string;
let root: string;
let server: import('node:http').Server;
let port: number;

beforeAll(async () => {
  dir = process.env.HOME as string;
  project = join(dir, PROJECT);
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(join(root, 'core'), { recursive: true });
  addVault(PROJECT, project);
  server = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
  attachAgentChat(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as import('node:net').AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  spawned.length = 0;
  _resetChatRegistry();
  resetSuperIndex();
  _resetSuperInbox();
});
afterEach(() => {
  for (const c of spawned) { c.emit('exit', 0, null); c.emit('close', 0, null); }
  _resetSuperInbox();
});

async function seed(child: Record<string, unknown>): Promise<void> {
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({
    ...emptySuperState(), session: SUPER, enabled: true,
    children: { [CHILD]: { sessionId: CHILD, brief: 'job', adopted: false, startedAt: 1, ...child } },
  }));
  resetSuperIndex();
  await readSuperState(root);
}

interface Opened { ws: import('ws').WebSocket; frames: Array<Record<string, unknown>>; closed: Promise<number>; status: number }

/** The window's own chat socket (loopback, same origin): its handshake status, frames and close. */
function open(query: string): Promise<Opened> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/agent/chat?vault=${PROJECT}&${query}`, { headers: { origin: `http://127.0.0.1:${port}` } });
    const frames: Array<Record<string, unknown>> = [];
    let closedWith: (c: number) => void = () => {};
    const closed = new Promise<number>((r) => { closedWith = r; });
    ws.on('message', (d) => { try { frames.push(JSON.parse(String(d))); } catch { /* a raw line */ } });
    ws.on('close', (code) => closedWith(code));
    ws.on('unexpected-response', (_req, res) => { closedWith(0); resolve({ ws, frames, closed, status: res.statusCode ?? 0 }); });
    ws.on('error', () => { /* the status or close says it */ });
    ws.on('open', () => resolve({ ws, frames, closed, status: 101 }));
  });
}

const refusedEnded = (o: Opened) => o.frames.some((f) => f.type === 'dc_meta' && f.subtype === 'error' && f.code === 'child_ended');

describe('a passive reopen never resumes an ended Super child', () => {
  it('an ended child (its record says ended, nothing runs it): refused, nothing spawns', async () => {
    await seed({ endedAt: 2 });
    const o = await open(`resume=${CHILD}&reattach=passive`);
    await o.closed;
    expect(refusedEnded(o)).toBe(true);
    expect(spawned).toHaveLength(0);
  });

  it('the same, named in upper case', async () => {
    await seed({ endedAt: 2 });
    const o = await open(`resume=${CHILD.toUpperCase()}&reattach=passive`);
    await o.closed;
    expect(refusedEnded(o)).toBe(true);
    expect(spawned).toHaveLength(0);
  });

  it('a child a Super end is closing right now: refused, nothing spawns', async () => {
    await seed({});
    const release = holdChatEnding(CHILD);
    try {
      const o = await open(`resume=${CHILD}&reattach=passive`);
      await o.closed;
      expect(refusedEnded(o)).toBe(true);
      expect(spawned).toHaveLength(0);
    } finally { release(); }
  });

  it('a live, unended child with nothing running it still resumes as today', async () => {
    await seed({});
    const o = await open(`resume=${CHILD}&reattach=passive`);
    expect(o.status).toBe(101);
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    expect(refusedEnded(o)).toBe(false);
    o.ws.close();
    await o.closed;
  });

  it('an explicit (non-passive) Resume of an ended child is the owner\'s and still opens', async () => {
    await seed({ endedAt: 2 });
    const o = await open(`resume=${CHILD}`);
    expect(o.status).toBe(101);
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    expect(refusedEnded(o)).toBe(false);
    o.ws.close();
    await o.closed;
  });
});
