// A chat started before the server knew its own address (an app restart: the boot wakes a Super
// before the listen) got no window key, and every `super`/`window` verb it ran said not_a_chat for
// good (Tilki 2026-12-20). Pinned here: such a process restarts in place once a window adopts it,
// and the successor carries the key; a process born with the key is never restarted for it; and
// the CLI in a keyless chat names the fix instead of a bare refusal.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';

const spawned: FakeChild[] = [];
const spawnEnvs: Array<Record<string, string | undefined>> = [];

class FakeChild extends EventEmitter {
  stdin = { write: vi.fn(), end: vi.fn() };
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill = vi.fn();
  pid = 4344;
}

vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>();
  return {
    ...real,
    spawn: vi.fn((_file: string, _args: string[], o: { env?: Record<string, string | undefined> }) => {
      const child = new FakeChild();
      spawned.push(child);
      spawnEnvs.push(o?.env ?? {});
      return child as unknown as import('node:child_process').ChildProcess;
    }),
  };
});

const { startChatSession } = await import('../../src/server/routes/agent-chat.js');
const { findLiveChat } = await import('../../src/server/routes/agent-chat-live.js');
const { resetWindowControl, setWindowControlBase } = await import('../../src/lib/window-control.js');
const { callWindow, windowKeyMissing } = await import('../../src/cli/commands/window.js');
const { notTheSuperAgent, callSuper } = await import('../../src/cli/commands/super.js');

class FakeWs extends EventEmitter {
  OPEN = 1;
  readyState = 1;
  send = vi.fn();
  close = vi.fn(() => { this.readyState = 3; });
  ping = vi.fn(() => { this.emit('pong'); });
  terminate = vi.fn(() => { this.readyState = 3; this.emit('close'); });
  drop(): void { this.readyState = 3; this.emit('close'); }
}
const asWs = (ws: FakeWs) => ws as unknown as import('ws').WebSocket;

function start(): { ws: FakeWs; id: string } {
  const ws = new FakeWs();
  const id = randomUUID();
  startChatSession(asWs(ws), '/tmp/agent-chat-window-key-test', {
    bypass: false, sessionId: id, resumeId: '', model: '', effort: '', mode: 'basic', account: '',
    initialPrompt: '', deferPrompt: false,
  });
  return { ws, id };
}

describe('a chat started before the server knew its address', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    spawned.length = 0;
    spawnEnvs.length = 0;
    resetWindowControl();
    // A test run from inside a dreamcontext chat must not hand the spawn its own key.
    vi.stubEnv('DREAMCONTEXT_WINDOW_TOKEN', undefined);
    vi.stubEnv('DREAMCONTEXT_WINDOW_URL', undefined);
  });
  afterEach(() => {
    for (const c of spawned) c.emit('close', 0);
    resetWindowControl();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('is restarted in place when a window adopts it, and the successor has the window key', async () => {
    const { ws, id } = start();
    expect(spawnEnvs[0].DREAMCONTEXT_WINDOW_TOKEN).toBeUndefined();
    expect(spawnEnvs[0].DREAMCONTEXT_WINDOW_URL).toBeUndefined();
    expect(spawnEnvs[0].DREAMCONTEXT_WINDOW_KEY_MISSING).toBe('1');
    ws.drop();
    // The server is listening now; the restored window adopts the running process.
    setWindowControlBase('http://127.0.0.1:4173');
    const ws2 = new FakeWs();
    expect(findLiveChat(id)!.adopt(asWs(ws2))).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(spawned[0].stdin.end).toHaveBeenCalledTimes(1);
    spawned[0].emit('close', 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(spawned).toHaveLength(2);
    expect(spawnEnvs[1].DREAMCONTEXT_WINDOW_URL).toBe('http://127.0.0.1:4173');
    expect(spawnEnvs[1].DREAMCONTEXT_WINDOW_TOKEN).toMatch(/^[0-9a-f]{48}$/);
    expect(spawnEnvs[1].DREAMCONTEXT_WINDOW_KEY_MISSING).toBe('');
  });

  it('a chat born with its key is adopted as is, never restarted for it', async () => {
    setWindowControlBase('http://127.0.0.1:4173');
    const { ws, id } = start();
    expect(spawnEnvs[0].DREAMCONTEXT_WINDOW_TOKEN).toMatch(/^[0-9a-f]{48}$/);
    ws.drop();
    expect(findLiveChat(id)!.adopt(asWs(new FakeWs()))).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(spawned[0].stdin.end).not.toHaveBeenCalled();
    expect(spawned).toHaveLength(1);
  });
});

describe('the CLI in a chat with no window key', () => {
  const keyless = { DREAMCONTEXT_WINDOW_KEY_MISSING: '1', DREAMCONTEXT_CHAT_TAB: '1', DREAMCONTEXT_TAB_SESSION: 'abc', DREAMCONTEXT_TEAM_ROUTE: 'super' } as NodeJS.ProcessEnv;

  it('names the fix (close and reopen the chat) instead of a bare not_a_chat', async () => {
    expect(windowKeyMissing(keyless)).toBe(true);
    const w = await callWindow('state', {}, keyless);
    expect(w.body).toMatchObject({ error: 'not_a_chat', reason: 'window_key_missing' });
    expect(String(w.body.todo)).toMatch(/close this chat and open it again/);
    const s = await callSuper('state', {}, keyless);
    expect(s.body).toMatchObject({ error: 'not_a_chat', reason: 'window_key_missing' });
    expect(notTheSuperAgent(keyless).todo).toMatch(/close this chat and open it again/);
  });

  it('a terminal, or a chat that never gets a key (an app chat), keeps the plain refusal', async () => {
    expect(windowKeyMissing({})).toBe(false);
    expect(windowKeyMissing({ DREAMCONTEXT_CHAT_TAB: '1', DREAMCONTEXT_WINDOW_KEY_MISSING: '' })).toBe(false);
    const w = await callWindow('state', {}, {});
    expect(w.body.reason).toBeUndefined();
  });
});
