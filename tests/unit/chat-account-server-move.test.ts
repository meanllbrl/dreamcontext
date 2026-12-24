/**
 * An owed account switch on a pane NO window holds is performed by the server (limit-mesaji,
 * owner 2026-11-25: "Bizim iki tane deli gibi hesabımız var").
 *
 * ── What broke ──────────────────────────────────────────────────────────────────────────
 * A weekly limit landed on the Super's account while the owner was on Telegram and the app's
 * window was closed. The switch was announced, but only a window performs the restart: the
 * detached pane announced it to nobody, its stall clock never ran (it waits for a socket), every
 * Telegram message bypassed the switch gate ("nobody could perform the restart") and every
 * inbox event turn went on into the refused account. Ten minutes of the same refusal on his
 * phone, his "Hey" among them, while the second account sat idle.
 *
 * This drives the REAL `startChatSession` with a scripted child: a detached pane whose turn is
 * refused ends its child and starts the same conversation on the account with room, the refused
 * message as its first turn; an attached pane still leaves the restart to its window.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';

const HOME = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const home = mkdtempSync(`${tmpdir()}/server-move-home-`);
  process.env.HOME = home;
  return home;
});

/** The CHAT processes only. The server also starts short helper processes on its own clock (the auth
 *  watch asks `claude auth status` once, 2 s after the first pane): counted here, one landing in a
 *  slow run read as a second pane. */
const spawned: Array<{ child: FakeChild; env: Record<string, string | undefined> }> = [];

class FakeChild extends EventEmitter {
  stdin = { write: vi.fn(), end: vi.fn() };
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill = vi.fn();
  pid = 4246;
}

vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>();
  return {
    ...real,
    spawn: vi.fn((_cmd: string, args: string[], o?: { env?: Record<string, string | undefined> }) => {
      const child = new FakeChild();
      if (args.some((a) => a.includes('stream-json'))) spawned.push({ child, env: o?.env ?? {} });
      return child as unknown as import('node:child_process').ChildProcess;
    }),
  };
});

const accountsState = vi.hoisted(() => ({
  accounts: [] as Array<Record<string, unknown>>,
  rejections: {} as Record<string, { until: number; window: string }>,
  probeMs: 0,
}));

vi.mock('../../src/lib/claude-accounts.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/claude-accounts.js')>();
  return {
    ...real,
    listClaudeAccounts: vi.fn(() => accountsState.accounts),
    getClaudeAccount: vi.fn((id: string) => accountsState.accounts.find((a) => a.id === id) ?? null),
    // The module's own `getClaudeAccount` call is not the mock's: the spawn gate is mocked whole.
    resolveConfigDir: vi.fn((id: string | null | undefined) => {
      if (!id) return HOME;
      const a = accountsState.accounts.find((x) => x.id === id);
      if (!a) throw new Error(`No such account: ${id}`);
      return (a.configDir as string | null) ?? HOME;
    }),
  };
});
vi.mock('../../src/lib/claude-limit-rejections.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/claude-limit-rejections.js')>();
  return {
    ...real,
    readAccountRejections: vi.fn(() => accountsState.rejections),
    recordAccountRejection: vi.fn((id: string) => {
      const r = { until: Date.now() + 3_600_000, window: 'weekly' };
      accountsState.rejections = { ...accountsState.rejections, [id]: r };
      return { ...r, at: Date.now(), estimated: false };
    }),
  };
});
vi.mock('../../src/lib/claude-usage-probe.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/claude-usage-probe.js')>();
  const probe = vi.fn(async () => {
    if (accountsState.probeMs) await new Promise((r) => setTimeout(r, accountsState.probeMs));
    return { status: 'healthy-unmeasured', reason: 'test' };
  });
  return { ...real, probeAccountUsage: probe, probeAccountForDecision: probe };
});

const { startChatSession } = await import('../../src/server/routes/agent-chat.js');
const { _resetChatRegistry } = await import('../../src/lib/assistant/chat-registry.js');
const { findLiveChat } = await import('../../src/server/routes/agent-chat-live.js');

class FakeWs extends EventEmitter {
  OPEN = 1;
  readyState = 1;
  send = vi.fn();
  close = vi.fn();
  ping = vi.fn();
}

const SPARE_DIR = join(HOME, '.dreamcontext', 'claude-accounts', 'spare');
const account = (id: string, configDir: string | null, preferred: boolean) => ({
  id, accountUuid: `uuid-${id}`, email: `${id}@example.test`, organizationUuid: 'org', organizationName: 'Acme',
  tier: 'max', configDir, preferred,
});

let convSeq = 0;
function start() {
  const ws = new FakeWs();
  const conversation = `conv-move-${++convSeq}`;
  startChatSession(ws as unknown as import('ws').WebSocket, '/tmp/server-move-test', {
    bypass: false, sessionId: conversation, resumeId: '', model: '', effort: '', initialPrompt: '', deferPrompt: false,
    account: '', mode: 'basic', vault: 'acme-app',
  });
  return { ws, child: spawned[spawned.length - 1]!.child, conversation };
}

function userFrames(child: FakeChild): string[] {
  return child.stdin.write.mock.calls
    .map(([chunk]) => { try { return JSON.parse(String(chunk)); } catch { return null; } })
    .filter((f) => f?.type === 'user')
    .map((f) => f.message.content[0].text as string);
}

const say = (ws: FakeWs, text: string) => ws.emit('message', JSON.stringify({ type: 'user', text }));
const emit = (child: FakeChild, frame: unknown) => child.stdout.emit('data', Buffer.from(`${JSON.stringify(frame)}\n`));

const refusal = {
  type: 'assistant',
  message: { model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: "You've hit your weekly limit · resets 4am (Europe/Istanbul)" }] },
  error: 'rate_limit', isApiErrorMessage: true, apiErrorStatus: 429,
  quotaLimits: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 3600, rateLimitType: 'seven_day' },
};
const result = { type: 'result', subtype: 'success', is_error: false, result: '', session_id: 'conv-x' };

describe('an owed account switch with no window', () => {
  beforeEach(() => {
    spawned.length = 0;
    _resetChatRegistry();
    accountsState.accounts = [account('main', null, true), account('spare', SPARE_DIR, false)];
    accountsState.rejections = {};
  });
  afterEach(() => { accountsState.accounts = []; accountsState.rejections = {}; accountsState.probeMs = 0; });

  it('the first refusal moves the pane on the server: same conversation, the account with room, the refused message resent', async () => {
    const { ws, child, conversation } = start();
    say(ws, 'Hey');
    await vi.waitFor(() => expect(userFrames(child)).toEqual(['Hey']));
    // The window closes: the pane detaches and keeps running, as a Super does on Telegram.
    ws.readyState = 3;
    ws.emit('close');
    emit(child, refusal);
    // The decision settles before the refused turn's own `result` arrives (review r2): the turn
    // still in flight does not make the pane "not moving", so Telegram stays quiet.
    expect(await findLiveChat(conversation)?.limitMoving?.()).toBe(true);
    expect(child.stdin.end).not.toHaveBeenCalled();
    emit(child, result);
    expect(await findLiveChat(conversation)?.limitMoving?.()).toBe(true);
    await vi.waitFor(() => expect(child.stdin.end).toHaveBeenCalled());
    child.emit('close', 0, null);
    await vi.waitFor(() => expect(spawned).toHaveLength(2));
    const next = spawned[1]!;
    expect(next.env.CLAUDE_CONFIG_DIR).toBe(SPARE_DIR);
    await vi.waitFor(() => expect(userFrames(next.child)).toEqual(['Hey']));
    // The refused account never got a second try.
    expect(userFrames(child)).toEqual(['Hey']);
  });

  it('a message that comes while the move is owed rides it, never into the refused account', async () => {
    accountsState.rejections = { main: { until: Date.now() + 3_600_000, window: 'weekly' } };
    const { ws, child } = start();
    ws.readyState = 3;
    ws.emit('close');
    // A standing refusal: the gate moves before trying.
    say(ws, 'devam');
    await vi.waitFor(() => expect(child.stdin.end).toHaveBeenCalled());
    expect(userFrames(child)).toEqual([]);
    child.emit('close', 0, null);
    await vi.waitFor(() => expect(spawned).toHaveLength(2));
    await vi.waitFor(() => expect(userFrames(spawned[1]!.child)).toEqual(['devam']));
  });

  it('a message that arrives while the post-refusal decision is still being made rides the move too (review r1)', async () => {
    accountsState.probeMs = 150;
    const { ws, child } = start();
    say(ws, 'go');
    await vi.waitFor(() => expect(userFrames(child)).toEqual(['go']));
    ws.readyState = 3;
    ws.emit('close');
    emit(child, refusal);
    emit(child, result);
    // The chooser is still probing: his next message queues behind its decision.
    say(ws, 'Hey');
    await vi.waitFor(() => expect(child.stdin.end).toHaveBeenCalled(), { timeout: 3000 });
    child.emit('close', 0, null);
    await vi.waitFor(() => expect(spawned).toHaveLength(2));
    await vi.waitFor(() => expect(userFrames(spawned[1]!.child)).toEqual(['go', 'Hey']));
    expect(userFrames(child)).toEqual(['go']);
  });

  it('background work keeps the pane: no move under it, and the pane says it is not moving (he is told)', async () => {
    const { ws, child, conversation } = start();
    say(ws, 'go');
    await vi.waitFor(() => expect(userFrames(child)).toEqual(['go']));
    emit(child, { type: 'system', subtype: 'background_tasks_changed', tasks: [{ id: 'sh1' }] });
    ws.readyState = 3;
    ws.emit('close');
    emit(child, refusal);
    emit(child, result);
    expect(await findLiveChat(conversation)?.limitMoving?.()).toBe(false);
    await new Promise((r) => setTimeout(r, 50));
    expect(child.stdin.end).not.toHaveBeenCalled();
    // The work ends: the owed move runs now.
    emit(child, { type: 'system', subtype: 'background_tasks_changed', tasks: [] });
    await vi.waitFor(() => expect(child.stdin.end).toHaveBeenCalled());
    child.emit('close', 0, null);
    await vi.waitFor(() => expect(userFrames(spawned[1]!.child)).toEqual(['go']));
  });

  it('a pane its window still holds leaves the restart to the window', async () => {
    const { ws, child } = start();
    say(ws, 'go');
    await vi.waitFor(() => expect(userFrames(child)).toEqual(['go']));
    emit(child, refusal);
    emit(child, result);
    await vi.waitFor(() => expect(ws.send.mock.calls.some(([raw]) => String(raw).includes('"account_switch"'))).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    expect(child.stdin.end).not.toHaveBeenCalled();
    expect(spawned).toHaveLength(1);
  });
});
