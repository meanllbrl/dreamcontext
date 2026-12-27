/**
 * Field 2026-12-08: an app relaunch cut eight Super children mid-job. The stopping server wrote
 * each one `gone`, and the next boot reopened none whose tab the window did not bring back (the
 * Super ran headless): only one went on by itself.
 *
 *  - a child the server's own stop cuts keeps its working row (no gone), so the next boot's cut
 *    pass resumes it;
 *  - at boot the server reopens every cut child the window did not bring back, retrying a
 *    `retry` inside the grace, never a finished or a returned one.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-cut-reopen-home-`);
});

import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _resetChatRegistry, registerChat, type ChatHandle } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { GONE_DEBOUNCE_MS } from '../../src/lib/assistant/delegations.js';
import {
  BOOT_REOPEN_EVERY_MS, BOOT_REOPEN_WAIT_MS, _resetSuperInbox, _superInboxDrained, attachSuperInbox, noteServerStopping, setBootChildReopener, startSuperInbox,
} from '../../src/lib/super/inbox.js';
import { resetWindowControl } from '../../src/lib/window-control.js';

const SUPER = 'sup-1';
let dir: string;
let root: string;

const reg = (sid: string, mode = 'basic'): ChatHandle => registerChat({ sessionId: sid, conversationId: null, vault: 'acme', mode });
const kid = (sid: string, row: string) => ({ sessionId: sid, brief: `brief of ${sid}`, adopted: false, startedAt: 1, row, mode: 'plan' });

async function drain(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await vi.advanceTimersByTimeAsync(0);
    await _superInboxDrained();
  }
}
async function advance(ms: number, step = 5_000): Promise<void> {
  for (let left = ms; left > 0; left -= step) {
    await vi.advanceTimersByTimeAsync(Math.min(step, left));
    await drain();
  }
}

function makeVault(children: Record<string, unknown>): void {
  root = join(dir, 'acme', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({
    ...emptySuperState(), session: SUPER, enabled: true, children,
    // On the stage (a card each): the window would restore them, so they are not held.
    containers: Object.keys(children).map((sid) => ({ id: `chat-${sid}`, kind: 'chat', ref: sid, shape: 'tall', place: 'float' })),
  }));
}

async function relaunch(): Promise<void> {
  _resetSuperInbox();
  _resetChatRegistry();
  resetSuperIndex();
  const sup = reg(SUPER, 'super');
  sup.userSent('');
  sup.observe({ type: 'result' });
  await startSuperInbox([root]);
  attachSuperInbox({ id: `inbox-${Math.random()}`, sessionId: SUPER, attached: () => true, idle: () => true, deliver: async () => true });
  await drain();
}

const items = async (kind: string, sid?: string) => (await readSuperState(root)).queue.filter((q) => q.kind === kind && (!sid || q.sessionId === sid));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'], now: Date.now() });
  dir = mkdtempSync(join(tmpdir(), 'super-cut-reopen-'));
  _resetChatRegistry();
  resetSuperIndex();
  _resetSuperInbox();
  resetWindowControl();
});
afterEach(async () => {
  await drain().catch(() => undefined);
  vi.useRealTimers();
  _resetSuperInbox();
  rmSync(dir, { recursive: true, force: true });
});

describe("a server that is not the app's own", () => {
  it("only reads at its boot: the app's working children are not cut off, reopened or written about", async () => {
    makeVault({ a: kid('a', 'working') });
    // His message being worked on right now: only the app's server may put it back in line.
    const state = JSON.parse(readFileSync(join(root, SUPER_STATE_REL), 'utf-8'));
    state.queue = [{ id: 'q-1', sessionId: SUPER, kind: 'thread-job', state: 'delivered', createdAt: Date.now(), thread: { ref: 'acme:_super:20261227-100000-abcd', handoff: 'h-0123456789ab', intent: 'job' }, text: 'Post' }];
    writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify(state));
    const before = readFileSync(join(root, SUPER_STATE_REL), 'utf-8');
    const reopened: string[] = [];
    setBootChildReopener(async (_key, sid) => { reopened.push(sid); return 'ok'; });
    await startSuperInbox([root], { repair: false });
    await advance(BOOT_REOPEN_WAIT_MS + 10_000);
    expect(reopened).toEqual([]);
    expect(readFileSync(join(root, SUPER_STATE_REL), 'utf-8')).toBe(before);
  });
});

describe('a server stop cuts, it never makes a child gone', { timeout: 30_000 }, () => {
  it('a working child the stop ends keeps its row and gets no gone item; the next boot tells the Super it restarted', async () => {
    makeVault({ a: kid('a', 'working'), b: kid('b', 'working') });
    // Both run when the server starts: nothing is cut at this boot.
    const ha = reg('a'); ha.userSent('go');
    const hb = reg('b'); hb.userSent('go');
    const sup = reg(SUPER, 'super');
    sup.userSent('');
    sup.observe({ type: 'result' });
    await startSuperInbox([root]);
    await drain();
    expect(await items('restarted')).toHaveLength(0);
    noteServerStopping();
    ha.exited();
    hb.exited();
    await advance(GONE_DEBOUNCE_MS + 10_000);
    let s = await readSuperState(root);
    expect(s.children.a.row).toBe('working');
    expect(s.children.b.row).toBe('working');
    expect(await items('gone')).toHaveLength(0);
    // The app comes back with no window: both are cut, both are told once.
    await relaunch();
    s = await readSuperState(root);
    expect((await items('restarted')).map((q) => q.sessionId).sort()).toEqual(['a', 'b']);
    expect(s.children.a.resuming).toBeTypeOf('number');
  });
});

describe('at boot the server reopens every cut child the window did not bring back', { timeout: 30_000 }, () => {
  it('each cut child is reopened after the wait; a returned or finished one is not', async () => {
    makeVault({ a: kid('a', 'working'), b: kid('b', 'asking'), back: kid('back', 'working'), fin: kid('fin', 'done') });
    await relaunch();
    const calls: string[] = [];
    setBootChildReopener(async (_key, sid) => { calls.push(sid); reg(sid); return 'ok'; });
    // The window brings one tab back in time.
    reg('back');
    await advance(BOOT_REOPEN_WAIT_MS - 5_000);
    expect(calls).toEqual([]);
    await advance(10_000);
    expect(calls.sort()).toEqual(['a', 'b']);
  });

  it('a reopen that cannot start yet is tried again, inside the grace only', async () => {
    makeVault({ a: kid('a', 'working') });
    await relaunch();
    let n = 0;
    setBootChildReopener(async () => { n += 1; return n < 3 ? 'retry' : 'ok'; });
    await advance(BOOT_REOPEN_WAIT_MS + 2 * BOOT_REOPEN_EVERY_MS + 5_000);
    expect(n).toBe(3);
    await advance(10 * BOOT_REOPEN_EVERY_MS);
    expect(n).toBe(3);
  });
});
