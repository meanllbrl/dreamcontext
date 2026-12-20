// `super end` of an idle child whose window never answers (field 2026-12-04: two finished Super
// children after a context handoff, `super end` failing `no_answer` all night). The socket the
// server holds stays OPEN and answers pings (the browser does that below the page), but no page
// reads it, so the park frame is never answered. An END of an idle child now ends without the
// window; a plain park, and an end of a child that is working or was just looked at, still wait.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';

const spawned: FakeChild[] = [];

class FakeChild extends EventEmitter {
  stdin = { write: vi.fn(), end: vi.fn() };
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill = vi.fn();
  pid = 4545;
}

vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>();
  return {
    ...real,
    spawn: vi.fn(() => {
      const child = new FakeChild();
      spawned.push(child);
      return child as unknown as import('node:child_process').ChildProcess;
    }),
  };
});

const { startChatSession } = await import('../../src/server/routes/agent-chat.js');
const { _resetChatParkForTests, parkChat, findParkable, END_PARK_CONTEXT, PARK_ANSWER_MS } = await import('../../src/server/chat-park.js');

/** An OPEN socket nobody reads: it takes every frame, pongs every ping, never answers. */
class SilentWs extends EventEmitter {
  OPEN = 1;
  readyState = 1;
  send = vi.fn();
  close = vi.fn(() => { this.readyState = 3; });
  ping = vi.fn(() => { this.emit('pong'); });
  terminate = vi.fn(() => { this.readyState = 3; this.emit('close'); });
  parkFrames(): Array<Record<string, unknown>> {
    return this.send.mock.calls
      .map(([raw]) => { try { return JSON.parse(String(raw)) as Record<string, unknown>; } catch { return {}; } })
      .filter((f) => f.subtype === 'park');
  }
}

function startIdle(): { ws: SilentWs; child: FakeChild; id: string } {
  const ws = new SilentWs();
  const id = randomUUID();
  startChatSession(ws as unknown as import('ws').WebSocket, '/tmp/chat-park-unanswered-test', {
    bypass: false, sessionId: id, resumeId: '', model: '', effort: '', mode: 'basic', account: '',
    initialPrompt: '', deferPrompt: false,
  });
  return { ws, child: spawned[spawned.length - 1], id };
}

describe('an end the window never answers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T00:30:00Z'));
    spawned.length = 0;
    _resetChatParkForTests();
  });
  afterEach(() => {
    for (const c of spawned) c.emit('close', 0);
    vi.useRealTimers();
  });

  it('`super end` of an idle child drains it without the window', async () => {
    const { ws, child, id } = startIdle();
    expect(findParkable(id)).not.toBeNull();
    const outcome = parkChat(id, 'super-end', { end: true }, END_PARK_CONTEXT);
    expect(ws.parkFrames()).toHaveLength(1);
    expect(child.stdin.end).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(PARK_ANSWER_MS);
    await expect(outcome).resolves.toBe('drained');
    expect(child.stdin.end).toHaveBeenCalledTimes(1);
    expect(findParkable(id)).toBeNull();
  });

  it('a forced end drains it too', async () => {
    const { child, id } = startIdle();
    const outcome = parkChat(id, 'super-end', { end: true, force: true }, END_PARK_CONTEXT);
    await vi.advanceTimersByTimeAsync(PARK_ANSWER_MS);
    await expect(outcome).resolves.toBe('drained');
    expect(child.stdin.end).toHaveBeenCalledTimes(1);
  });

  it('a plain park (the load sweep) still answers no_answer and keeps the process', async () => {
    const { child, id } = startIdle();
    const outcome = parkChat(id, 'machine', {}, { pressure: 'soft' });
    await vi.advanceTimersByTimeAsync(PARK_ANSWER_MS);
    await expect(outcome).resolves.toBe('no_answer');
    expect(child.stdin.end).not.toHaveBeenCalled();
    expect(findParkable(id)).not.toBeNull();
  });

  it('a child the owner just looked at is not ended without the window', async () => {
    const { ws, child, id } = startIdle();
    ws.emit('message', Buffer.from(JSON.stringify({ type: 'focus' })));
    const outcome = parkChat(id, 'super-end', { end: true }, END_PARK_CONTEXT);
    await vi.advanceTimersByTimeAsync(PARK_ANSWER_MS);
    await expect(outcome).resolves.toBe('no_answer');
    expect(child.stdin.end).not.toHaveBeenCalled();
  });

  it('a window that answers in time still decides (its refusal stands)', async () => {
    const { ws, child, id } = startIdle();
    const outcome = parkChat(id, 'super-end', { end: true }, END_PARK_CONTEXT);
    const frame = ws.parkFrames()[0];
    ws.emit('message', Buffer.from(JSON.stringify({ type: 'park_result', id: frame.id, ok: false, error: 'focused' })));
    await expect(outcome).resolves.toBe('focused');
    await vi.advanceTimersByTimeAsync(PARK_ANSWER_MS);
    expect(child.stdin.end).not.toHaveBeenCalled();
  });
});
