/**
 * Rows, not turns (plan r4 D5, D6, D10, D15-D18, AC1-AC6), through the REAL registry and inbox
 * on a fake clock:
 *  - a child's turn end opens no super turn; it settles into `done` 30 s later with exactly one
 *    `done` item, `settling` while the window runs; a restart inside the window adds no second;
 *  - only question / done / gone / stuck reach the super: an error turn is `stuck`, an owner
 *    Stop or a limit switch is `done`, a stale child is `stuck` once and back to working when it
 *    moves; a permission never reaches it;
 *  - what piles up while the super is busy goes in ONE batch; a batch whose process exits goes
 *    to the successor, dropped after two exits; a `done` whose child works again is never sent;
 *  - a steered turn spends no question attempt, and the owner lease holds the pump 15 s;
 *  - while an escalation or the super's own ask is open nothing is delivered, recap included;
 *  - a v1 record from main reads (idle items dropped) and every registered child gets a row;
 *    the sweep stops on disable and reset.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-rows-home-`);
});

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STALE_MS, _resetChatRegistry, registerChat, type ChatHandle } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex, superKey, superRecordPath } from '../../src/lib/super/store.js';
import { DONE_SETTLE_MS, OWNER_LEASE_MS, READOPT_GRACE_MS, READOPT_RESUME_GRACE_MS, STALE_SWEEP_MS, STOPPED_SETTLE_MS, emptySuperState, type SuperState } from '../../src/lib/super/types.js';
import { GONE_DEBOUNCE_MS } from '../../src/lib/assistant/delegations.js';
import { REASK_TEXT, RESUME_TEXT, readOutbox } from '../../src/lib/super/outbox.js';
import { superRestoreHold } from '../../src/lib/super/restore.js';
import { createAgent } from '../../src/lib/agents/store.js';
import {
  RESTARTED_LINE, RESUME_MAX_MS, _resetSuperInbox, _superInboxDrained, _sweepArmed, attachSuperInbox, noteChatStarted, reconcileRows, startSuperInbox,
  noteOwnerActivity, superOwnerSpoke, superTurnEnded, writeSuper, type SuperEventFrame, type SuperInbox,
} from '../../src/lib/super/inbox.js';
import { disableSuper } from '../../src/lib/super/handover.js';
import { resetWindowControl } from '../../src/lib/window-control.js';

const SUPER = 'sup-1';
let dir: string;
let root: string;

const W = { timeout: 10_000 };
const reg = (sid: string, mode = 'basic'): ChatHandle => registerChat({ sessionId: sid, conversationId: null, vault: 'acme', mode });
const child = (sid: string, row?: string) => ({ sessionId: sid, brief: `brief of ${sid}`, adopted: true, startedAt: 1, ...(row ? { row } : {}) });
const askQuestion = (h: ChatHandle, requestId: string) => h.observe({
  type: 'control_request', request_id: requestId,
  request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Which database?', options: [{ label: 'postgres' }] }] } },
});
const askPermission = (h: ChatHandle, requestId: string) => h.observe({
  type: 'control_request', request_id: requestId,
  request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm -rf build' } },
});

async function drain(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await vi.advanceTimersByTimeAsync(0);
    await _superInboxDrained();
  }
}
/** The clock moves in steps, the inbox's real file I/O drained after each: a timer re-armed
 *  after a read (the sweep) is armed at the time it would be, not after one big jump. */
async function advance(ms: number, step = 5_000): Promise<void> {
  for (let left = ms; left > 0; left -= step) {
    await vi.advanceTimersByTimeAsync(Math.min(step, left));
    await drain();
  }
}

function makeVault(state: Partial<SuperState> | Record<string, unknown>): void {
  root = join(dir, 'acme', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SUPER, enabled: true, ...state }));
}

function fakeInbox() {
  const delivered: Array<{ text: string; event: SuperEventFrame }> = [];
  const flags = { busy: false };
  const inbox: SuperInbox = {
    id: `inbox-${Math.random()}`,
    sessionId: SUPER,
    attached: () => true,
    idle: () => !flags.busy,
    deliver: async (text, event) => { delivered.push({ text, event }); return true; },
  };
  return { inbox, delivered, flags };
}

/** A handed-over vault with `children` registered and working, the super chat idle and attached. */
async function boot(children: string[], over: Record<string, unknown> = {}) {
  makeVault({ children: Object.fromEntries(children.map((sid) => [sid, child(sid, 'working')])), ...over });
  const sup = reg(SUPER, 'super');
  sup.userSent('');
  sup.observe({ type: 'result' });
  const hs = children.map((sid) => { const h = reg(sid); h.userSent('go'); return h; });
  await startSuperInbox([root]);
  const fi = fakeInbox();
  const detach = attachSuperInbox(fi.inbox);
  await drain();
  return { sup, hs, detach, ...fi };
}

const items = async (kind: string, sid?: string) => (await readSuperState(root)).queue.filter((q) => q.kind === kind && (!sid || q.sessionId === sid));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'], now: Date.now() });
  dir = mkdtempSync(join(tmpdir(), 'super-rows-'));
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

describe('rows, not turns (AC1)', { timeout: 30_000 }, () => {
  it('5 children each ending 3 turns, each next turn inside the settle window, open 0 super turns; then each has exactly one done', async () => {
    const ids = ['c1', 'c2', 'c3', 'c4', 'c5'];
    const { hs, delivered } = await boot(ids);
    for (let round = 0; round < 3; round += 1) {
      for (const h of hs) h.observe({ type: 'result' });
      await advance(DONE_SETTLE_MS / 4);
      if (round < 2) for (const h of hs) h.userSent('next step');
      await advance(DONE_SETTLE_MS / 4);
    }
    expect(delivered).toHaveLength(0);
    const mid = await readSuperState(root);
    for (const sid of ids) expect(mid.children[sid]).toMatchObject({ row: 'working', settling: true });
    expect(await items('done')).toHaveLength(0);
    await advance(DONE_SETTLE_MS);
    const s = await readSuperState(root);
    for (const sid of ids) {
      expect(s.children[sid].row).toBe('done');
      expect(s.children[sid].settling).toBeUndefined();
      expect(await items('done', sid)).toHaveLength(1);
    }
    // Done items reach the super, batched (never one turn per turn end).
    expect(delivered.length).toBeGreaterThan(0);
    expect(delivered.length).toBeLessThanOrEqual(ids.length);
    expect(delivered.every((d) => d.event.kind === 'batch')).toBe(true);
  });

  it('a server restart inside the settle window produces exactly one done, never two', async () => {
    const { hs } = await boot(['c1']);
    hs[0].observe({ type: 'result' });
    await advance(DONE_SETTLE_MS / 2);
    // The inbox's timers and memory go; the record and the registry stay.
    _resetSuperInbox();
    resetSuperIndex();
    await startSuperInbox([root]);
    attachSuperInbox(fakeInbox().inbox);
    await drain();
    expect((await readSuperState(root)).children.c1).toMatchObject({ row: 'working', settling: true });
    await advance(DONE_SETTLE_MS);
    expect(await items('done', 'c1')).toHaveLength(1);
    await reconcileRows(root);
    await advance(STALE_SWEEP_MS);
    expect(await items('done', 'c1')).toHaveLength(1);
  });

  it('a restart that re-registers the child fresh (no last turn) still settles it once, via the sweep', async () => {
    const { hs } = await boot(['c1']);
    hs[0].observe({ type: 'result' });
    await advance(DONE_SETTLE_MS / 2);
    _resetSuperInbox();
    _resetChatRegistry();
    resetSuperIndex();
    const sup = reg(SUPER, 'super');
    sup.userSent('');
    sup.observe({ type: 'result' });
    reg('c1');
    await startSuperInbox([root]);
    attachSuperInbox(fakeInbox().inbox);
    await drain();
    // `starting` is not work: the row stays as it was until the clock says idle.
    expect((await readSuperState(root)).children.c1.row).toBe('working');
    await advance(STALE_SWEEP_MS + DONE_SETTLE_MS + STALE_SWEEP_MS);
    expect((await readSuperState(root)).children.c1.row).toBe('done');
    expect(await items('done', 'c1')).toHaveLength(1);
  });
});

describe('only decisions reach the super (AC2)', { timeout: 30_000 }, () => {
  it('an error turn is stuck/error; an owner Stop is done; a limit switch keeps working (its job goes on on the next account)', async () => {
    const { hs } = await boot(['err', 'stop', 'lim']);
    hs[0].observe({ type: 'result', is_error: true });
    hs[1].interrupted();
    hs[1].observe({ type: 'result', is_error: true });
    hs[2].markLimited();
    hs[2].observe({ type: 'result', is_error: true });
    // An owner Stop and a limit switch settle on the long window (not done while he redirects).
    await advance(STOPPED_SETTLE_MS + 100);
    const s = await readSuperState(root);
    expect(s.children.err).toMatchObject({ row: 'stuck', stuckReason: 'error' });
    expect(s.children.stop.row).toBe('done');
    // Plan gemini-esitlik criterion 7: a limit is never `done` (lastTurnOutcome 'limit').
    expect(s.children.lim.row).toBe('working');
    expect(await items('stuck')).toHaveLength(1);
    expect((await items('stuck'))[0].sessionId).toBe('err');
    expect(await items('done')).toHaveLength(1);
    expect((await items('done'))[0].sessionId).toBe('stop');
  });

  it('a stale child is stuck once per episode, the sweep stays armed while it is the only row, and it is working again when it moves', async () => {
    const { hs } = await boot(['c1']);
    expect(_sweepArmed(root)).toBe(true);
    await advance(STALE_MS + STALE_SWEEP_MS + 100);
    let s = await readSuperState(root);
    expect(s.children.c1).toMatchObject({ row: 'stuck', stuckReason: 'stale' });
    expect(_sweepArmed(root)).toBe(true);
    await advance(STALE_SWEEP_MS * 3);
    expect(await items('stuck', 'c1')).toHaveLength(1);
    // It moves (a frame, no status change: only the clock and the sweep see it).
    hs[0].observe({ type: 'assistant', message: { content: [] } });
    await advance(STALE_SWEEP_MS + 100);
    s = await readSuperState(root);
    expect(s.children.c1.row).toBe('working');
  });

  it('a child that starts a turn and asks at once keeps its permission open (verify finding: the working write raced the asking one)', async () => {
    const { hs } = await boot(['c1']);
    hs[0].observe({ type: 'result' });
    await advance(1_000);
    hs[0].userSent('do it');
    askPermission(hs[0], 'perm-race');
    await drain();
    await advance(1_000);
    const q = (await items('permission', 'c1')).find((x) => x.requestId === 'perm-race');
    expect(q?.state).toBe('pending');
    expect((await readSuperState(root)).children.c1.row).toBe('asking');
  });

  it('a permission never reaches the super', async () => {
    const { hs, delivered } = await boot(['c1']);
    askPermission(hs[0], 'perm-1');
    await advance(1_000);
    expect(delivered).toHaveLength(0);
    expect(await items('permission', 'c1')).toHaveLength(1);
  });
});

describe('batching (AC3)', { timeout: 30_000 }, () => {
  it('4 children finishing while the super is busy produce ONE turn with all four', async () => {
    const ids = ['c1', 'c2', 'c3', 'c4'];
    const { hs, delivered, flags } = await boot(ids);
    flags.busy = true;
    for (const h of hs) h.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 100);
    expect(delivered).toHaveLength(0);
    flags.busy = false;
    superTurnEnded(SUPER);
    await drain();
    await vi.waitFor(() => expect(delivered).toHaveLength(1), W);
    expect(delivered[0].event.kind).toBe('batch');
    expect(delivered[0].event.items?.map((i) => i.child).sort()).toEqual(ids);
    expect(delivered[0].text.split('\n')[0]).toMatch(/^\[super events\] batch=\S+ items=4$/);
  });

  it('a super that dies mid-batch hands its successor the same items; after two exits they are dropped', async () => {
    const { hs, delivered, detach } = await boot(['c1', 'c2']);
    for (const h of hs) h.observe({ type: 'result' });
    // Both settle at the same instant; whatever went, collect it.
    await advance(DONE_SETTLE_MS + 100);
    expect(delivered.length).toBeGreaterThan(0);
    const firstIds = delivered[0].event.items!.map((i) => i.item).sort();
    detach();
    await drain();
    for (const q of (await readSuperState(root)).queue.filter((x) => firstIds.includes(x.id))) {
      expect(q).toMatchObject({ state: 'pending', exits: 1 });
    }
    const second = fakeInbox();
    const detach2 = attachSuperInbox(second.inbox);
    await drain();
    await vi.waitFor(() => expect(second.delivered.length).toBeGreaterThan(0), W);
    expect(second.delivered[0].event.items!.map((i) => i.item).sort()).toEqual(expect.arrayContaining(firstIds));
    detach2();
    await drain();
    for (const q of (await readSuperState(root)).queue.filter((x) => firstIds.includes(x.id))) expect(q.state).toBe('done');
    const third = fakeInbox();
    attachSuperInbox(third.inbox);
    await drain();
    expect(third.delivered.flatMap((d) => d.event.items ?? []).filter((i) => firstIds.includes(i.item))).toEqual([]);
  });

  it('a done whose child started working again before delivery is never delivered', async () => {
    const { hs, delivered, flags } = await boot(['c1']);
    flags.busy = true;
    hs[0].observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 100);
    expect((await items('done', 'c1'))[0]?.state).toBe('pending');
    hs[0].userSent('one more thing');
    await drain();
    expect((await readSuperState(root)).children.c1.row).toBe('working');
    flags.busy = false;
    superTurnEnded(SUPER);
    await drain();
    expect(delivered).toHaveLength(0);
    expect((await items('done', 'c1'))[0].state).toBe('done');
  });
});

describe('owner first (AC4)', { timeout: 30_000 }, () => {
  it('legacy: a steered turn spends no question attempt, and the owner lease holds the pump 15 s', async () => {
    const { hs, delivered } = await boot(['c1']);
    askQuestion(hs[0], 'req-1');
    await drain();
    await vi.waitFor(() => expect(delivered).toHaveLength(1), W);
    // A record from before direct questions: the question is the super's until it escalates.
    await writeSuper(root, (s) => { for (const q of s.queue) delete q.direct; });
    superOwnerSpoke(SUPER);
    superTurnEnded(SUPER);
    await drain();
    const q = (await items('question', 'c1'))[0];
    expect(q.state).toBe('pending');
    expect(q.attempts).toBeUndefined();
    expect(delivered).toHaveLength(1);
    await advance(OWNER_LEASE_MS + 200);
    await vi.waitFor(() => expect(delivered).toHaveLength(2), W);
  });
});

describe('instant events (owner 2026-10-27)', { timeout: 30_000 }, () => {
  it('a child\'s done reaches the idle super DONE_SETTLE_MS (2 s) after its turn ends, not 30 s', async () => {
    const { hs, delivered } = await boot(['c1']);
    const t0 = Date.now();
    hs[0].observe({ type: 'result' });
    await advance(DONE_SETTLE_MS - 100, 100);
    expect(delivered).toHaveLength(0);
    await advance(200, 100);
    expect(delivered).toHaveLength(1);
    expect(delivered[0].text).toMatch(/child=c1 event=done/);
    expect(Date.now() - t0).toBeLessThanOrEqual(2_100);
  });

  it('a super mid-turn takes the done the moment its turn ends, no extra wait', async () => {
    const { sup, hs, delivered } = await boot(['c1']);
    sup.userSent('a long job');
    hs[0].observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 5_000);
    expect(delivered).toHaveLength(0);
    expect((await items('done', 'c1'))[0]?.state).toBe('pending');
    sup.observe({ type: 'result' });
    await drain();
    expect(delivered).toHaveLength(1);
  });

  it('his message\'s lease ends with the turn it is in: a done waits for that turn, not 15 s', async () => {
    const { sup, hs, delivered } = await boot(['c1']);
    // The bridge writes his message (the registry sees it), then stamps the lease.
    sup.userSent('how is it going?');
    superOwnerSpoke(SUPER);
    hs[0].observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 100, 100);
    expect(delivered).toHaveLength(0);
    const t = Date.now();
    sup.observe({ type: 'result' });
    await drain();
    expect(delivered).toHaveLength(1);
    expect(Date.now() - t).toBeLessThan(OWNER_LEASE_MS);
  });

  it('his message written while the super was idle: the lease waits for the turn it starts, then ends with it', async () => {
    const { sup, hs, delivered } = await boot(['c1']);
    superOwnerSpoke(SUPER);
    hs[0].observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 100, 100);
    // No turn seen yet: the lease holds (a frame racing his message never lets an event in).
    expect(delivered).toHaveLength(0);
    sup.userSent('hi');
    sup.observe({ type: 'result' });
    await drain();
    expect(delivered).toHaveLength(1);
  });

  it('his message written INTO a running turn keeps the full lease: it may run as its own turn after that end (D18)', async () => {
    const { sup, hs, delivered } = await boot(['c1']);
    sup.userSent('an event turn');
    superOwnerSpoke(SUPER, Date.now(), [], [], true);
    hs[0].observe({ type: 'result' });
    // The running turn ends; his frame raced its result and has not opened its own turn yet.
    sup.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 100, 100);
    expect(delivered).toHaveLength(0);
    await advance(OWNER_LEASE_MS, 1_000);
    expect(delivered).toHaveLength(1);
  });

  it('a turn the owner STOPPED is not done 2 s later: it keeps the long window (he is writing the correction)', async () => {
    const { hs, delivered } = await boot(['c1']);
    hs[0].interrupted();
    hs[0].observe({ type: 'result', is_error: true });
    await advance(DONE_SETTLE_MS * 3, 500);
    expect(await items('done', 'c1')).toHaveLength(0);
    expect(delivered).toHaveLength(0);
    // He writes the correction: it works again, no done ever went out.
    hs[0].userSent('no, do it the other way');
    await advance(STOPPED_SETTLE_MS, 5_000);
    expect(await items('done', 'c1')).toHaveLength(0);
    // That turn ends normally: done in the short window.
    hs[0].observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 200, 100);
    expect(await items('done', 'c1')).toHaveLength(1);
  });

  it('a stopped turn left alone is done after the long window', async () => {
    const { hs } = await boot(['c1']);
    hs[0].interrupted();
    hs[0].observe({ type: 'result', is_error: true });
    await advance(STOPPED_SETTLE_MS + 1_000);
    expect(await items('done', 'c1')).toHaveLength(1);
  });

  it('his typing still holds the pump the full lease, even after a turn ends', async () => {
    const { sup, hs, delivered } = await boot(['c1']);
    sup.userSent('x');
    superOwnerSpoke(SUPER);
    await noteOwnerActivity(root);
    hs[0].observe({ type: 'result' });
    sup.observe({ type: 'result' });
    await advance(DONE_SETTLE_MS + 100, 100);
    expect(delivered).toHaveLength(0);
    await advance(OWNER_LEASE_MS, 1_000);
    expect(delivered).toHaveLength(1);
  });
});

describe('a single question (AC5, D1)', { timeout: 30_000 }, () => {
  it('while the super\'s own ask is open only a child\'s question waits (D1, owner 2026-11-06): the recap and a finished job go', async () => {
    const { delivered } = await boot([], {
      children: { c1: child('c1', 'done') },
      queue: [
        { id: 'q-ask', sessionId: SUPER, kind: 'ask', state: 'escalated', ownerText: 'Ship it?', createdAt: 1 },
        { id: 'q-rec', sessionId: SUPER, kind: 'recap', state: 'pending', createdAt: Date.now() },
        { id: 'q-d', sessionId: 'c1', kind: 'done', state: 'pending', createdAt: 3 },
      ],
    });
    await vi.waitFor(() => expect(delivered).toHaveLength(1), W);
    expect(delivered[0].text).toMatch(/^\[super recap\]/);
    superTurnEnded(SUPER);
    await drain();
    await vi.waitFor(() => expect(delivered.filter((d) => !d.text.startsWith('[super owed]'))).toHaveLength(2), W);
    expect(delivered.filter((d) => !d.text.startsWith('[super owed]'))[1].event.items?.map((i) => i.item)).toEqual(['q-d']);
    // His question is still open: nothing closed it.
    expect((await readSuperState(root)).queue.find((q) => q.id === 'q-ask')?.state).toBe('escalated');
  });

  it('an escalation whose child stopped asking never blocks', async () => {
    const { delivered } = await boot([], {
      children: { c1: child('c1', 'done'), c2: child('c2', 'done') },
      queue: [
        { id: 'q-esc', sessionId: 'c1', kind: 'question', requestId: 'gone-req', state: 'escalated', ownerText: 'Which?', createdAt: 1 },
        { id: 'q-d', sessionId: 'c2', kind: 'done', state: 'pending', createdAt: 2 },
      ],
    });
    await drain();
    await vi.waitFor(() => expect(delivered).toHaveLength(1), W);
    expect((await readSuperState(root)).queue.find((q) => q.id === 'q-esc')?.state).toBe('done');
  });
});

describe('one data source (AC6) and the sweep\'s death (D17)', { timeout: 30_000 }, () => {
  it('a v1 record from main reads with containers, children and session intact; idle items drop; registered children get a row', async () => {
    makeVault({
      children: { c1: child('c1'), c2: child('c2'), c3: child('c3') },
      containers: [{ id: 'chat-c1', kind: 'chat', ref: 'c1', title: 'c1' }],
      queue: [
        { id: 'q-i', sessionId: 'c2', kind: 'idle', state: 'pending', createdAt: 1 },
        { id: 'q-q', sessionId: 'c1', kind: 'question', requestId: 'r1', state: 'pending', createdAt: 2 },
      ],
    });
    const s = await readSuperState(root);
    expect(s.session).toBe(SUPER);
    expect(Object.keys(s.children).sort()).toEqual(['c1', 'c2', 'c3']);
    expect(s.containers.map((c) => c.id)).toEqual(['chat-c1']);
    expect(s.queue.map((q) => q.id)).toEqual(['q-q']);
    expect(s.pool).toEqual([]);
    expect(s.ownerBatches).toEqual([]);
    // c1 works, c2 is idle (a restart mid-turn must not leave it in Calisiyor), c3 not registered.
    const sup = reg(SUPER, 'super');
    sup.userSent('');
    sup.observe({ type: 'result' });
    reg('c1').userSent('go');
    const h2 = reg('c2');
    h2.userSent('x');
    h2.observe({ type: 'result' });
    await startSuperInbox([root]);
    await drain();
    const after = await readSuperState(root);
    expect(after.children.c1.row).toBe('working');
    expect(after.children.c2.row).toBe('done');
    expect(after.children.c3.row).toBeUndefined();
    expect(after.queue.filter((q) => q.kind === 'done')).toEqual([]);
  });

  it('the sweep is armed only while a row works, and stops on disable and on reset', async () => {
    await boot(['c1']);
    expect(_sweepArmed(root)).toBe(true);
    await disableSuper(root);
    await drain();
    expect(_sweepArmed(root)).toBe(false);
    _resetSuperInbox();
    resetSuperIndex();
    _resetChatRegistry();
    await boot(['c2']);
    expect(_sweepArmed(root)).toBe(true);
    _resetSuperInbox();
    expect(_sweepArmed(root)).toBe(false);
  });
});

describe('a relaunch brings back no old news (field 2026-10-21)', { timeout: 30_000 }, () => {
  const kid = (sid: string, extra: Record<string, unknown> = {}) => ({ sessionId: sid, brief: `brief of ${sid}`, adopted: false, startedAt: 1, ...extra });
  const card = (sid: string) => ({ id: `chat-${sid}`, kind: 'chat', ref: sid, shape: 'tall', place: 'float' });
  const before = {
    children: {
      gone1: kid('gone1', { row: 'gone' }),
      closed1: kid('closed1', { row: 'done' }),
      own1: kid('own1', { adopted: true, row: 'gone' }),
      ask1: kid('ask1', { row: 'asking' }),
      live1: kid('live1', { row: 'done' }),
      parked1: kid('parked1', { row: 'done' }),
      ended1: kid('ended1', { row: 'done', endedAt: 1 }),
    },
    containers: ['gone1', 'ask1', 'live1', 'parked1'].map(card),
    queue: [
      { id: 'q-g', sessionId: 'gone1', kind: 'gone', state: 'done', createdAt: 1, batch: 'b-1' },
      { id: 'q-o', sessionId: 'own1', kind: 'gone', state: 'done', createdAt: 1, batch: 'b-1' },
      { id: 'q-c', sessionId: 'closed1', kind: 'done', state: 'done', createdAt: 1, batch: 'b-1' },
      { id: 'q-l', sessionId: 'live1', kind: 'done', state: 'done', createdAt: 1, batch: 'b-1' },
      { id: 'q-a', sessionId: 'ask1', kind: 'question', requestId: 'req-1', state: 'delivered', createdAt: 2, batch: 'b-2' },
    ],
  };
  const relaunch = async () => {
    const sup = reg(SUPER, 'super');
    sup.userSent('');
    sup.observe({ type: 'result' });
    await startSuperInbox([root], { parked: (sid) => sid === 'parked1' });
    const fi = fakeInbox();
    attachSuperInbox(fi.inbox);
    await drain();
    return fi;
  };

  it('the held ones (gone, closed, parked, ended, the owner\'s gone chat) get no gone event; the live ones come back with no done again', async () => {
    makeVault(before);
    const { delivered } = await relaunch();
    // The window resumes only the live ones.
    reg('ask1');
    reg('live1');
    await advance(READOPT_GRACE_MS + GONE_DEBOUNCE_MS + DONE_SETTLE_MS + STALE_SWEEP_MS);
    const s = await readSuperState(root);
    expect(s.queue.filter((q) => q.kind === 'gone').map((q) => q.id).sort()).toEqual(['q-g', 'q-o']);
    expect(s.queue.filter((q) => q.kind === 'done').map((q) => q.id).sort()).toEqual(['q-c', 'q-l']);
    expect(delivered.filter((d) => /event=(gone|done)/.test(d.text))).toHaveLength(0);
    // Who the next relaunch resumes, by the same record.
    const hold = (sid: string, parked = false) => superRestoreHold(s, sid, parked);
    expect([hold('gone1'), hold('closed1'), hold('own1'), hold('parked1', true), hold('ended1')]).toEqual(['gone', 'closed', 'gone', 'parked', 'ended']);
    expect([hold('ask1'), hold('live1')]).toEqual([null, null]);
  });

  it('a child that does not come back is reported gone once, and once only across a second relaunch', async () => {
    makeVault(before);
    await relaunch();
    await advance(READOPT_GRACE_MS + GONE_DEBOUNCE_MS);
    // The one cut off mid-job (asking: told to ask again) gets the longer grace: a slow tab restore is no
    // gone, or the Super delegates the job a second time (AC14).
    expect((await items('gone')).map((q) => q.sessionId)).not.toContain('ask1');
    await advance(READOPT_RESUME_GRACE_MS - READOPT_GRACE_MS);
    // The two the window was to bring back did not come: that is news, once.
    expect((await items('gone')).map((q) => q.sessionId).sort()).toEqual(['ask1', 'gone1', 'live1', 'own1']);
    _resetSuperInbox();
    _resetChatRegistry();
    resetSuperIndex();
    await relaunch();
    await advance(READOPT_RESUME_GRACE_MS + GONE_DEBOUNCE_MS);
    const gone = (await items('gone')).map((q) => q.sessionId).sort();
    expect(gone).toEqual(['ask1', 'gone1', 'live1', 'own1']);
  });

  it('a gone child that starts again is no longer held, and its next exit is reported', async () => {
    makeVault(before);
    await relaunch();
    const h = reg('gone1');
    await noteChatStarted('gone1');
    await drain();
    let s = await readSuperState(root);
    expect(s.children.gone1.row).toBeUndefined();
    expect(superRestoreHold(s, 'gone1', false)).toBeNull();
    h.exited();
    await advance(GONE_DEBOUNCE_MS + 1_000);
    s = await readSuperState(root);
    expect(s.children.gone1.row).toBe('gone');
    expect(s.queue.filter((q) => q.sessionId === 'gone1' && q.kind === 'gone')).toHaveLength(2);
  });

  it('a gone child with no card (retired to make room) gets its card back when it starts again (task super-kart-kaydi)', async () => {
    makeVault(before);
    await relaunch();
    expect((await readSuperState(root)).containers.some((c) => c.ref === 'own1')).toBe(false);
    reg('own1');
    await noteChatStarted('own1');
    await drain();
    const s = await readSuperState(root);
    expect(s.children.own1.row).toBeUndefined();
    expect(s.containers.some((c) => c.kind === 'chat' && c.ref === 'own1')).toBe(true);
  });

  it('a held child left working or asking at the quit is set gone quietly: no event, its question closed, no endless sweep', async () => {
    makeVault({
      children: { shut: kid('shut', { row: 'working' }), shutAsk: kid('shutAsk', { row: 'asking' }) },
      queue: [{ id: 'q-s', sessionId: 'shutAsk', kind: 'question', requestId: 'r-s', state: 'delivered', createdAt: 1, batch: 'b-1' }],
    });
    await relaunch();
    let s = await readSuperState(root);
    expect([s.children.shut.row, s.children.shutAsk.row]).toEqual(['gone', 'gone']);
    expect(s.queue.find((q) => q.id === 'q-s')?.state).toBe('done');
    expect(_sweepArmed(root)).toBe(false);
    await advance(READOPT_GRACE_MS + GONE_DEBOUNCE_MS);
    s = await readSuperState(root);
    expect(s.queue.filter((q) => q.kind === 'gone')).toHaveLength(0);
    // Its question is still asked again once the owner wakes it (outbox).
    expect((await readOutbox(root)).map((i) => i.child)).toEqual(['shutAsk']);
  });

  it('a question open when the app went down is asked again once the child is back: one message, never two', async () => {
    makeVault(before);
    await relaunch();
    const reask = async () => (await readOutbox(root)).filter((i) => i.text === REASK_TEXT).map((i) => i.child);
    expect(await reask()).toEqual(['ask1']);
    // A second relaunch before the child came back adds none.
    _resetSuperInbox();
    _resetChatRegistry();
    resetSuperIndex();
    await relaunch();
    expect(await reask()).toEqual(['ask1']);
  });

  // Field 2026-11-08: an account switch and an update each restarted the app; eight children came
  // back idle, read `done`, and the Super had to write "continue" to each by hand.
  describe('a child the restart cut off mid-job resumes by itself', () => {
    const cutVault = () => makeVault({
      children: {
        mid: kid('mid', { row: 'working' }),
        fin: kid('fin', { row: 'done' }),
        settl: kid('settl', { row: 'working', settling: true }),
      },
      containers: ['mid', 'fin', 'settl'].map(card),
    });
    const resumeFor = async () => (await readOutbox(root)).filter((i) => i.text === RESUME_TEXT).map((i) => i.child).sort();

    it('stays working (resuming), never done, the Super gets one restarted line, and the server keeps its continue turn', async () => {
      cutVault();
      const { delivered } = await relaunch();
      // The window restores the three tabs; none runs a turn by itself.
      const h = reg('mid');
      reg('fin');
      reg('settl');
      await advance(READOPT_GRACE_MS + DONE_SETTLE_MS + 2 * STALE_SWEEP_MS);
      let s = await readSuperState(root);
      expect(s.children.mid.row).toBe('working');
      expect(s.children.mid.resuming).toBeTypeOf('number');
      expect(await items('done', 'mid')).toHaveLength(0);
      // One restarted item, for the cut-off child only; a finished one stays finished.
      expect((await items('restarted')).map((q) => q.sessionId)).toEqual(['mid']);
      expect(s.children.fin.row).toBe('done');
      expect(await items('done', 'fin')).toHaveLength(0);
      // A row inside its settle window had finished its turn: no resume, it settles as before.
      expect(s.children.settl.row).toBe('done');
      expect(s.children.settl.resuming).toBeUndefined();
      expect(await resumeFor()).toEqual(['mid']);
      const told = delivered.map((d) => d.text).join('\n');
      expect(told).toMatch(/child=mid event=restarted/);
      expect(told).toContain(RESTARTED_LINE);
      expect(told).not.toMatch(/child=mid event=done/);
      // The continue turn runs and ends: now it is done, once.
      h.userSent(RESUME_TEXT);
      await advance(5_000);
      s = await readSuperState(root);
      expect(s.children.mid.row).toBe('working');
      expect(s.children.mid.resuming).toBeUndefined();
      h.observe({ type: 'result' });
      await advance(DONE_SETTLE_MS + STALE_SWEEP_MS);
      s = await readSuperState(root);
      expect(s.children.mid.row).toBe('done');
      expect(await items('done', 'mid')).toHaveLength(1);
    });

    it('a second relaunch before it came back adds no second restarted item and no second continue turn', async () => {
      cutVault();
      await relaunch();
      _resetSuperInbox();
      _resetChatRegistry();
      resetSuperIndex();
      await relaunch();
      expect((await items('restarted')).map((q) => q.sessionId)).toEqual(['mid']);
      expect(await resumeFor()).toEqual(['mid']);
    });

    it('a child whose continue turn never runs is stuck after RESUME_MAX_MS, never done', async () => {
      cutVault();
      await relaunch();
      reg('mid');
      await advance(RESUME_MAX_MS + 2 * STALE_SWEEP_MS, 30_000);
      const s = await readSuperState(root);
      expect(s.children.mid.row).toBe('stuck');
      expect(s.children.mid.resuming).toBeUndefined();
      expect(await items('done', 'mid')).toHaveLength(0);
      expect(await items('stuck', 'mid')).toHaveLength(1);
    });

    it('an asking child whose question item had already closed is still asked again, never told to continue', async () => {
      makeVault({
        children: { ask: kid('ask', { row: 'asking' }) },
        containers: [card('ask')],
        queue: [{ id: 'q-a', sessionId: 'ask', kind: 'question', requestId: 'r-a', state: 'done', createdAt: 1, batch: 'b-1' }],
      });
      await relaunch();
      expect((await readOutbox(root)).filter((i) => i.child === 'ask').map((i) => i.text)).toEqual([REASK_TEXT]);
    });

    it('a member Super\'s children get the same: the working one its continue turn, the asking one its question again', async () => {
      makeVault({});
      mkdirSync(join(superRecordPath(root, 'm:rota'), '..'), { recursive: true });
      writeFileSync(superRecordPath(root, 'm:rota'), JSON.stringify({
        ...emptySuperState(), session: 'sess-rota', enabled: true, member: 'rota',
        children: { mWork: kid('mWork', { row: 'working' }), mAsk: kid('mAsk', { row: 'asking' }) },
        containers: ['mWork', 'mAsk'].map(card),
      }));
      createAgent(root, { slug: 'rota', title: 'Rota Planner', prompt: 'Plans routes.' }, { approve: { now: new Date() } });
      await relaunch();
      const key = superKey(root, 'm:rota');
      const texts = Object.fromEntries((await readOutbox(key)).map((i) => [i.child, i.text]));
      expect(texts).toEqual({ mWork: RESUME_TEXT, mAsk: REASK_TEXT });
      const m = await readSuperState(key);
      expect([m.children.mWork.resuming, m.children.mAsk.resuming].every((v) => typeof v === 'number')).toBe(true);
      expect(m.queue.filter((q) => q.kind === 'restarted').map((q) => q.sessionId).sort()).toEqual(['mAsk', 'mWork']);
    });

    it('an asking child gets its question asked again, not a second continue, and no done meanwhile', async () => {
      makeVault({
        children: { ask: kid('ask', { row: 'asking' }) },
        containers: [card('ask')],
        queue: [{ id: 'q-a', sessionId: 'ask', kind: 'question', requestId: 'r-a', state: 'delivered', createdAt: 1, batch: 'b-1' }],
      });
      await relaunch();
      reg('ask');
      await advance(READOPT_GRACE_MS + DONE_SETTLE_MS + 2 * STALE_SWEEP_MS);
      const s = await readSuperState(root);
      expect(s.children.ask.row).toBe('working');
      expect(await items('done', 'ask')).toHaveLength(0);
      expect((await readOutbox(root)).filter((i) => i.child === 'ask').map((i) => i.text)).toEqual([REASK_TEXT]);
    });
  });

  // Field 2026-11-29: a child's turn had ended inside its settle window when the app went down.
  // Its tab did not come back, so the row read `working` and the Super never heard `done`.
  describe('a child that finished before the restart is done at boot', () => {
    const transcript = (sid: string, lines: Array<Record<string, unknown>>) => {
      const d = join(process.env.HOME!, '.claude', 'projects', '-acme');
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, `${sid}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    };
    const at = (ms: number) => new Date(ms).toISOString();
    const reply = (ms: number, stop = 'end_turn') => ({ type: 'assistant', timestamp: at(ms), message: { id: `m-${ms}`, role: 'assistant', stop_reason: stop, content: [{ type: 'text', text: 'Kuruldu.' }] } });
    const toolResult = (ms: number) => ({ type: 'user', timestamp: at(ms), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } });

    it('a settling child whose transcript ends on its finished reply: done with one done event, no continue turn, even with no tab', async () => {
      const t = Date.now() - 60_000;
      transcript('fin-boot', [toolResult(t), reply(t + 1_000), { type: 'system', subtype: 'stop_hook_summary', timestamp: at(t + 1_100) }]);
      transcript('cut-boot', [reply(t), toolResult(t + 1_000)]);
      transcript('bg-boot', [reply(t + 1_000)]);
      makeVault({
        children: {
          'fin-boot': kid('fin-boot', { row: 'working', settling: true }),
          // Its last line is a tool result: the turn did not end there, the boot leaves it.
          'cut-boot': kid('cut-boot', { row: 'working', settling: true }),
          // Not settling (its background work ran): a cut, as before, whatever its transcript says.
          'bg-boot': kid('bg-boot', { row: 'working' }),
        },
        containers: ['fin-boot', 'cut-boot', 'bg-boot'].map(card),
      });
      const { delivered } = await relaunch();
      const s = await readSuperState(root);
      expect(s.children['fin-boot'].row).toBe('done');
      expect(s.children['fin-boot'].settling).toBeUndefined();
      expect(s.children['fin-boot'].finishedAt).toBeTypeOf('number');
      expect(await items('done', 'fin-boot')).toHaveLength(1);
      expect(await items('restarted', 'fin-boot')).toHaveLength(0);
      expect(delivered.map((d) => d.text).join('\n')).toMatch(/child=fin-boot event=done/);
      expect(s.children['cut-boot'].row).toBe('working');
      expect(s.children['bg-boot'].resuming).toBeTypeOf('number');
      expect((await readOutbox(root)).filter((i) => i.text === RESUME_TEXT).map((i) => i.child)).toEqual(['bg-boot']);
      // Its tab never comes back: still one done, and a later gone says only that its chat closed
      // after that done (never a cut, never a second done).
      await advance(READOPT_RESUME_GRACE_MS + GONE_DEBOUNCE_MS + STALE_SWEEP_MS, 30_000);
      expect(await items('done', 'fin-boot')).toHaveLength(1);
      expect((await items('gone', 'fin-boot')).every((q) => q.afterDone === true && !q.cut)).toBe(true);
      expect((await readOutbox(root)).some((i) => i.child === 'fin-boot')).toBe(false);
    });

    it('a child cut by an earlier restart counts only with a reply after that cut', async () => {
      const cutAt = Date.now() - 30_000;
      transcript('old-reply', [reply(cutAt - 10_000)]);
      transcript('new-reply', [reply(cutAt + 10_000)]);
      makeVault({
        children: {
          'old-reply': kid('old-reply', { row: 'working', settling: true, resuming: cutAt }),
          'new-reply': kid('new-reply', { row: 'working', settling: true, resuming: cutAt }),
        },
        containers: ['old-reply', 'new-reply'].map(card),
      });
      await relaunch();
      const s = await readSuperState(root);
      expect(s.children['new-reply'].row).toBe('done');
      expect(s.children['new-reply'].resuming).toBeUndefined();
      expect(s.children['old-reply'].row).toBe('working');
      expect(await items('done', 'old-reply')).toHaveLength(0);
    });

    // Review round 1: the boot settle runs the live settle window's gates.
    it('a finished child whose FAILed review was not re-run after its commits: nudged (kept for its tab), no clean done, no continue turn', async () => {
      const t = Date.now() - 60_000;
      const call = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'assistant', timestamp: at(t), message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] } });
      const res = (id: string, content: string) => ({ type: 'user', timestamp: at(t), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } });
      transcript('rev-boot', [
        call('r1', 'Agent', { subagent_type: 'reviewer', prompt: 'review HEAD' }), res('r1', '## Review: FAIL\n\nNotes.'),
        call('c1', 'Bash', { command: 'git add -A && git commit -m "fix: x"' }), res('c1', '[super/x 1a2b3c4d] fix: x\n 1 file changed'),
        reply(t + 1_000),
      ]);
      makeVault({ children: { 'rev-boot': kid('rev-boot', { row: 'working', settling: true }) }, containers: [card('rev-boot')] });
      await relaunch();
      const s = await readSuperState(root);
      expect(s.children['rev-boot'].row).toBe('working');
      expect(s.children['rev-boot'].reviewNudgedAt).toBeTypeOf('number');
      expect(await items('done', 'rev-boot')).toHaveLength(0);
      const kept = (await readOutbox(root)).filter((i) => i.child === 'rev-boot').map((i) => i.text);
      expect(kept).toHaveLength(1);
      expect(kept[0]).not.toBe(RESUME_TEXT);
      expect(await items('restarted', 'rev-boot')).toHaveLength(0);
    });

    it('a member Super\'s settling child that finished is done at its boot too', async () => {
      transcript('mFin', [reply(Date.now() - 30_000)]);
      makeVault({});
      mkdirSync(join(superRecordPath(root, 'm:rota'), '..'), { recursive: true });
      writeFileSync(superRecordPath(root, 'm:rota'), JSON.stringify({
        ...emptySuperState(), session: 'sess-rota', enabled: true, member: 'rota',
        children: { mFin: kid('mFin', { row: 'working', settling: true }) },
        containers: [card('mFin')],
      }));
      createAgent(root, { slug: 'rota', title: 'Rota Planner', prompt: 'Plans routes.' }, { approve: { now: new Date() } });
      await relaunch();
      const m = await readSuperState(superKey(root, 'm:rota'));
      expect(m.children.mFin.row).toBe('done');
      expect(m.queue.filter((q) => q.sessionId === 'mFin' && q.kind === 'done')).toHaveLength(1);
      expect(m.queue.filter((q) => q.sessionId === 'mFin' && q.kind === 'restarted')).toHaveLength(0);
    });

    it('a reply that stopped on anything but end_turn, or a banner, is no finished turn', async () => {
      const { turnEndedInTranscript } = await import('../../src/lib/super/transcript-tail.js');
      const d = join(process.env.HOME!, '.claude', 'projects', '-acme');
      mkdirSync(d, { recursive: true });
      const file = (name: string, lines: Array<Record<string, unknown>>) => { const p = join(d, `${name}.jsonl`); writeFileSync(p, lines.map((l) => JSON.stringify(l)).join('\n') + '\n'); return p; };
      expect(await turnEndedInTranscript(file('tt-end', [reply(1_000)]))).toBe(1_000);
      expect(await turnEndedInTranscript(file('tt-tool', [reply(1_000, 'tool_use')]))).toBeNull();
      expect(await turnEndedInTranscript(file('tt-banner', [reply(1_000), { type: 'assistant', isApiErrorMessage: true, message: { model: '<synthetic>', stop_reason: 'end_turn', content: [] } }]))).toBeNull();
      expect(await turnEndedInTranscript(file('tt-side', [reply(1_000), { type: 'user', isSidechain: true, message: { content: 'sub' } }]))).toBe(1_000);
      expect(await turnEndedInTranscript(join(d, 'missing.jsonl'))).toBeNull();
      expect(await turnEndedInTranscript(null)).toBeNull();
    });
  });
});
