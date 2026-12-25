/**
 * A `super delegate` the window answers too late (field 2026-11-15: a hidden window on a loaded
 * Mac, three `delegate_unconfirmed` in a row for one job):
 *  - the agent hears `pending` (never asked to delegate again), and the start is kept;
 *  - the same job delegated again while it is pending is refused `starting`;
 *  - the window's late answer records the child exactly as one in time;
 *  - a late refusal keeps the job in the pool with the reason;
 *  - no answer at all (field 2026-11-25): the child the window did open is found by its first
 *    prompt, else the server starts it itself without a window; only a failed start pools it;
 *  - `pending` says NOT started, and an answer in time says `started: true` only once the child runs;
 *  - every step is a line in ~/.dreamcontext/logs/window-open.log.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-late-home-`);
});

import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { _resetChatRegistry, registerChat } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { _resetSuperInbox } from '../../src/lib/super/inbox.js';
import { resetCapacityForTests } from '../../src/lib/super/capacity.js';
import { handleSuperVerb, _setDelegateWaitsForTests } from '../../src/server/routes/super.js';
import { deliverSuperResult, mintWindowToken, resetWindowControl, sendSuperCommand } from '../../src/lib/window-control.js';
import { _setOpenLogHomeForTests } from '../../src/lib/window-open-log.js';
import { consumeCrewTicket, membersDelegating, mintCrewTicket, noteDelegating } from '../../src/lib/super/delegating.js';
import { superKey } from '../../src/lib/super/store.js';
import { _setHeadlessChildStartForTests } from '../../src/server/headless-child.js';
import { registerLiveChat, unregisterLiveChat, type LiveChatEntry } from '../../src/server/routes/agent-chat-live.js';
import { _resetStartClaimsForTests, claimDelegatedChild } from '../../src/lib/super/start-claim.js';

const CHILD = 'late-child';
const until = async (cond: () => Promise<boolean> | boolean, ms = 3_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await cond()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error('condition never held');
};

describe('window-control late answers', () => {
  beforeEach(() => resetWindowControl());

  it('an answer after the timeout reaches onLate once; the caller already heard no_window sent', async () => {
    const frames: Array<Record<string, unknown>> = [];
    const t = mintWindowToken({ send: (f) => { frames.push(f); return true; }, sessionId: 's1', mode: 'super' }).token;
    const late: unknown[] = [];
    const r = await sendSuperCommand(t, 'delegate', {}, { timeoutMs: 20, late: { lateMs: 500, onLate: (x) => late.push(x) } });
    expect(r).toMatchObject({ ok: false, error: 'no_window', sent: true });
    expect(deliverSuperResult(t, frames[0].id, { ok: true, result: { sessionId: 'x' } })).toBe(true);
    expect(deliverSuperResult(t, frames[0].id, { ok: true, result: { sessionId: 'x' } })).toBe(false);
    expect(late).toEqual([{ ok: true, result: { sessionId: 'x' } }]);
  });

  it('no answer by the end of the late wait is late_timeout; another chat cannot answer it', async () => {
    const frames: Array<Record<string, unknown>> = [];
    const t = mintWindowToken({ send: (f) => { frames.push(f); return true; }, sessionId: 's1', mode: 'super' }).token;
    const other = mintWindowToken({ send: () => true, sessionId: 'other', mode: 'basic' }).token;
    const late: unknown[] = [];
    await sendSuperCommand(t, 'delegate', {}, { timeoutMs: 10, late: { lateMs: 40, onLate: (x) => late.push(x) } });
    expect(deliverSuperResult(other, frames[0].id, { ok: true, result: {} })).toBe(false);
    await until(() => late.length === 1);
    expect(late[0]).toMatchObject({ ok: false, error: 'late_timeout' });
  });
});

describe('super delegate answered late', () => {
  let dir: string;
  let root: string;
  let token = '';
  const frames: Array<Record<string, unknown>> = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'super-late-'));
    root = join(dir, 'acme', '_dream_context');
    mkdirSync(join(root, 'state'), { recursive: true });
    frames.length = 0;
    _resetChatRegistry();
    resetSuperIndex();
    _resetSuperInbox();
    resetWindowControl();
    resetCapacityForTests();
    _setDelegateWaitsForTests({ answerMs: 40, graceMs: 10, lateMs: 300, marginMs: 100, quick: false });
    _setOpenLogHomeForTests(dir);
    // The window never answers by itself: each test answers (or not) when it wants.
    token = mintWindowToken({ send: (f) => { frames.push(f); return true; }, vault: 'acme', contextRoot: root, sessionId: 'sup-1', mode: 'super' }).token;
    writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: 'sup-1', enabled: true }));
  });
  const lives: LiveChatEntry[] = [];
  const liveChat = (id: string, extra: Partial<LiveChatEntry> = {}): LiveChatEntry => {
    const e: LiveChatEntry = {
      conversationId: id, projectRoot: join(dir, 'acme'), busy: true, turnStartedAt: Date.now(), lastTurnEndedAt: null,
      adopt: () => false, supersede: () => () => {}, holder: () => null, ...extra,
    };
    lives.push(e);
    registerLiveChat(e);
    return e;
  };
  /** The server's own start comes up at once (it registers the child like the real spawn). */
  const headless: Array<Record<string, unknown>> = [];
  const startsUp = (_ws: unknown, _root: string, opts: Record<string, unknown>) => { headless.push(opts); liveChat(String(opts.sessionId)); };
  afterEach(() => {
    _setHeadlessChildStartForTests(null);
    for (const e of lives.splice(0)) unregisterLiveChat(e);
    headless.length = 0;
    _setDelegateWaitsForTests(null);
    _setOpenLogHomeForTests(null);
    resetWindowControl();
    rmSync(dir, { recursive: true, force: true });
  });

  function req(body: unknown): IncomingMessage {
    const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
    Object.assign(r, { headers: { host: '127.0.0.1:4173', 'x-dreamcontext-window-token': token }, socket: { remoteAddress: '127.0.0.1' }, method: 'POST', url: '/' });
    setImmediate(() => { (r as unknown as PassThrough).end(JSON.stringify(body)); });
    return r;
  }
  async function delegate(body: Record<string, unknown>) {
    const out = { status: 0, json: {} as Record<string, unknown> } as ServerResponse & { status: number; json: Record<string, unknown> };
    (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
    (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
    await handleSuperVerb(req({ model: 'sonnet', ...body }), out, { verb: 'delegate' });
    return out;
  }
  const commands = () => frames.filter((f) => f.subtype === 'super_command');
  const log = () => (existsSync(join(dir, '.dreamcontext', 'logs', 'window-open.log')) ? readFileSync(join(dir, '.dreamcontext', 'logs', 'window-open.log'), 'utf-8') : '');

  it('says pending, refuses the same job again, and records the child when the window opens it late', async () => {
    const r = await delegate({ prompt: 'Build the export.', brief: 'export' });
    expect(r.status).toBe(200);
    expect(r.json.result).toMatchObject({ pending: true, started: false });
    expect(String((r.json.result as { do: string }).do)).toMatch(/^NOT STARTED YET.*Never tell the owner it started/);
    expect(String((r.json.result as { do: string }).do)).toMatch(/Do not delegate this job again/);
    expect(String((r.json.result as { do: string }).do)).toMatch(/starts it itself without a window/);
    // The frame tells the window it may still act after the server's answer.
    expect((commands()[0].args as { deadline: number }).deadline).toBeGreaterThan(Date.now() + 100);

    const again = await delegate({ prompt: 'Build the export.', brief: 'export' });
    expect(again.status).toBe(409);
    expect(again.json.error).toBe('starting');
    expect(commands()).toHaveLength(1);

    expect(deliverSuperResult(token, commands()[0].id, { ok: true, result: { sessionId: CHILD, got: Date.now(), hidden: true } })).toBe(true);
    await until(async () => !!(await readSuperState(root)).children[CHILD]);
    expect((await readSuperState(root)).children[CHILD]).toMatchObject({ brief: 'export', adopted: false });
    expect(log()).toMatch(/"event":"delegate_answer".*"sent":true/);
    expect(log()).toMatch(/"event":"delegate_late".*"hidden":true/);
    // Landed: the same prompt is no longer "starting".
    await until(async () => (await delegate({ prompt: 'Build the export.' })).json.error !== 'starting');
  });

  it('a late refusal keeps the job in the pool with the reason, and records no child', async () => {
    await delegate({ prompt: 'Draft the post.', brief: 'post' });
    deliverSuperResult(token, commands()[0].id, { ok: false, error: 'tabs_full' });
    await until(async () => (await readSuperState(root)).pool.length === 1);
    const s = await readSuperState(root);
    expect(Object.keys(s.children)).toEqual([]);
    expect(s.pool[0]).toMatchObject({ prompt: 'Draft the post.' });
    expect(s.pool[0].note).toMatch(/no room for another tab/);
  });

  it('a pool job whose late start was refused may wake its member again, after a pause', async () => {
    const row = { id: 'p-late', hash: 'h', prompt: 'Draft the post.', title: 'post', createdAt: Date.now(), held: true, woken: true };
    writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: 'sup-1', enabled: true, pool: [row] }));
    await delegate({ from: 'p-late' });
    deliverSuperResult(token, commands()[0].id, { ok: false, error: 'tabs_full' });
    await until(async () => !!(await readSuperState(root)).pool[0]?.note);
    const p = (await readSuperState(root)).pool[0];
    expect(p.maybeStarted).toBeUndefined();
    expect(p.woken).toBeUndefined();
    expect(p.wakeAfter).toBeGreaterThan(Date.now());
  });

  it('no answer at all by the end of the late wait: the server starts the child itself, the pool stays empty', async () => {
    _setHeadlessChildStartForTests(startsUp as never);
    await delegate({ prompt: 'Check the logs.', brief: 'logs', mode: 'develop' });
    await until(async () => Object.keys((await readSuperState(root)).children).length === 1, 2_000);
    const s = await readSuperState(root);
    expect(s.pool).toEqual([]);
    const [sid] = Object.keys(s.children);
    expect(s.children[sid]).toMatchObject({ brief: 'logs', mode: 'develop' });
    expect(headless).toHaveLength(1);
    expect(String(headless[0].initialPrompt)).toMatch(/Check the logs\./);
    expect(log()).toMatch(/"event":"delegate_late_headless".*"ok":true/);
    // Landed: the same job is no longer "starting".
    expect((await delegate({ prompt: 'Something else.' })).json.error).not.toBe('starting');
  });

  it('a window refusal past its deadline (`expired`) also starts the child without a window', async () => {
    _setHeadlessChildStartForTests(startsUp as never);
    await delegate({ prompt: 'Sort the inbox.', brief: 'inbox' });
    deliverSuperResult(token, commands()[0].id, { ok: false, error: 'expired' });
    await until(async () => Object.keys((await readSuperState(root)).children).length === 1);
    expect(headless).toHaveLength(1);
    expect((await readSuperState(root)).pool).toEqual([]);
  });

  it('a child the window did open whose answer was lost runs under the id the server named: recorded, no twin', async () => {
    _setHeadlessChildStartForTests(startsUp as never);
    // A first prompt over 8000 characters (the window's copy is cut there): the id still matches.
    await delegate({ prompt: `Fix the title. ${'x'.repeat(9_000)}`, brief: 'title' });
    const childId = String((commands()[0].args as { childId: string }).childId);
    expect(childId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    // The window opened it late, in the margin past its deadline, and its answer never came.
    setTimeout(() => liveChat(childId), 320);
    await until(async () => !!(await readSuperState(root)).children[childId], 2_000);
    expect(headless).toHaveLength(0);
    expect((await readSuperState(root)).pool).toEqual([]);
    expect(log()).toMatch(/"event":"delegate_late_found"/);
  });

  it('the same job stays `starting` until the late wait has really ended (no gap past the deadline)', async () => {
    _setHeadlessChildStartForTests(startsUp as never);
    await delegate({ prompt: 'Gap job.', brief: 'gap' });
    const deadline = (commands()[0].args as { deadline: number }).deadline;
    await until(() => Date.now() > deadline + 15);
    expect((await delegate({ prompt: 'Gap job.', brief: 'gap' })).json.error).toBe('starting');
  });

  it('no answer and the start without a window fails: the job lands in the pool, and is freed', async () => {
    _setHeadlessChildStartForTests((() => { throw new Error('no spawn'); }) as never);
    await delegate({ prompt: 'Check the logs.', brief: 'logs' });
    await until(async () => (await readSuperState(root)).pool.length === 1, 2_000);
    expect((await readSuperState(root)).pool[0].note).toMatch(/never opened this chat/);
    expect(log()).toMatch(/"event":"delegate_late".*"error":"late_timeout"/);
    expect(log()).toMatch(/"event":"delegate_late_headless".*"ok":false/);
  });

  it('an answer in time says started: true only once the child runs; else unverified, never started', async () => {
    _setDelegateWaitsForTests({ answerMs: 2_000, graceMs: 10, lateMs: 300, liveMs: 300, quick: false });
    const answer = (sid: string) => until(() => commands().length > 0).then(() => deliverSuperResult(token, commands()[0].id, { ok: true, result: { sessionId: sid } }));
    const [notLive] = await Promise.all([delegate({ prompt: 'Job one.', brief: 'one' }), answer('child-not-live')]);
    expect(notLive.json.result).toMatchObject({ sessionId: 'child-not-live', started: 'unverified' });
    expect(String((notLive.json.result as { do: string }).do)).toMatch(/Do not tell the owner it started/);
    frames.length = 0;
    const [isLive] = await Promise.all([delegate({ prompt: 'Job two.', brief: 'two' }), answer('child-live').then(() => liveChat('child-live'))]);
    expect(isLive.json.result).toMatchObject({ sessionId: 'child-live', started: true });
  });

  it('a job the pool cannot keep (a prompt over 16 KB) is told to be delegated again if it never opens', async () => {
    const r = await delegate({ prompt: `Big brief. ${'x'.repeat(17_000)}`, brief: 'big' });
    expect(r.json.result).toMatchObject({ pending: true });
    expect(String((r.json.result as { do: string }).do)).toMatch(/delegate it again \(a prompt over 16 KB is not kept/);
    deliverSuperResult(token, commands()[0].id, { ok: false, error: 'tabs_full' });
    await until(() => /delegate_late_lost/.test(log()));
    expect((await readSuperState(root)).pool).toEqual([]);
  });

  it('a pending start no longer counts as a delegate in flight (that count marks other spawns as crew)', async () => {
    await delegate({ prompt: 'Quiet job.', brief: 'quiet' });
    expect(noteDelegating(superKey(root), 0)).toBe(0);
    expect(membersDelegating(root)).toEqual([]);
  });

  it('a hand-over gets no late wait: a timeout is unconfirmed as before, and the window may not open it later', async () => {
    writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({
      ...emptySuperState(), session: 'sup-1', enabled: true,
      children: { 'old-child': { sessionId: 'old-child', brief: 'old', adopted: false, startedAt: 1 } },
    }));
    resetSuperIndex();
    const r = await delegate({ prompt: 'Take over the job.', brief: 'heir', succeeds: 'old-child' });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('delegate_unconfirmed');
    expect((commands()[0].args as { deadline: number }).deadline).toBeLessThan(Date.now() + 100);
    expect(deliverSuperResult(token, commands()[0].id, { ok: true, result: { sessionId: CHILD } })).toBe(false);
  });

  it('a crew ticket minted for a late wait still ties the child after the old 40 s', () => {
    const now = 1_000_000;
    const t = mintCrewTicket(root, 'm:rota', 'job-1', now, 6 * 60_000);
    expect(consumeCrewTicket(t, root, now + 120_000)).toBe('rota');
    const short = mintCrewTicket(root, 'm:rota', 'job-2', now);
    expect(consumeCrewTicket(short, root, now + 41_000)).toBeNull();
  });

  it('a pool job pending a late answer is refused `starting` on --from, and leaves the pool once it lands', async () => {
    writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({
      ...emptySuperState(), session: 'sup-1', enabled: true,
      pool: [{ id: 'p-late-1', title: 'kept job', prompt: 'Do the kept job.', hash: 'h', createdAt: 1 }],
    }));
    resetSuperIndex();
    const r = await delegate({ from: 'p-late-1' });
    expect(r.json.result).toMatchObject({ pending: true, from: 'p-late-1' });
    expect((await delegate({ from: 'p-late-1' })).json.error).toBe('starting');
    deliverSuperResult(token, commands()[0].id, { ok: true, result: { sessionId: CHILD } });
    await until(async () => (await readSuperState(root)).pool.length === 0);
    expect((await readSuperState(root)).children[CHILD]).toBeTruthy();
  });

  // Field 2026-11-30 02:45: one sleep delegate answered `pending`; the window opened it late
  // (23:46:41Z), which dropped its `starting` entry, and the same job delegated one second later
  // started a twin. A pending delegate starts exactly once, whichever way it lands.
  describe('a pending delegate starts exactly once', () => {
    beforeEach(() => _resetStartClaimsForTests());

    it('the window opens it late and the same job is delegated again at once: refused, one child', async () => {
      const job = { job: 'sleep', prompt: 'Run the sleep consolidation now.', brief: 'sleep' };
      expect((await delegate(job)).json.result).toMatchObject({ pending: true, started: false });
      // The late answer and the second delegate race (the field's 1 s gap, here none).
      const [, again] = await Promise.all([
        Promise.resolve().then(() => deliverSuperResult(token, commands()[0].id, { ok: true, result: { sessionId: CHILD } })),
        delegate(job),
      ]);
      expect(again.status).toBe(409);
      expect(['starting', 'already_running']).toContain(again.json.error);
      await until(async () => !!(await readSuperState(root)).children[CHILD]);
      // Landed and running: still refused, by the record now, whatever the words of the next one.
      const later = await delegate({ ...job, prompt: 'Sleep again please.' });
      expect(later.json).toMatchObject({ error: 'already_running', child: CHILD });
      expect(commands()).toHaveLength(1);
      expect(Object.keys((await readSuperState(root)).children)).toEqual([CHILD]);
      expect((await readSuperState(root)).children[CHILD]).toMatchObject({ sleep: true, jobKey: 'sleep' });
    });

    it('a second sleep in other words while the first is pending is refused `starting` (the job, not its wording)', async () => {
      expect((await delegate({ job: 'sleep', prompt: 'Sleep now.', brief: 'sleep' })).json.result).toMatchObject({ pending: true });
      expect((await delegate({ job: 'sleep', prompt: 'Run the consolidation, please.', brief: 'sleep' })).json.error).toBe('starting');
      expect(commands()).toHaveLength(1);
    });

    it('still `starting` while the late answer is handled: past the agent\'s clock, until the child is recorded', async () => {
      _setHeadlessChildStartForTests(startsUp as never);
      const r = await delegate({ prompt: 'Slow landing.', brief: 'slow' });
      const told = (r.json.result as { until: number }).until;
      // Past the clock the agent was told, the late wait has ended and its handling begins.
      await until(() => Date.now() > told + 5);
      const again = await delegate({ prompt: 'Slow landing.', brief: 'slow' });
      expect(['starting', 'already_running']).toContain(again.json.error);
      await until(async () => Object.keys((await readSuperState(root)).children).length === 1, 2_000);
      expect(commands()).toHaveLength(1);
      expect(headless).toHaveLength(1);
    });

    it('any job kind: two delegates of the same prompt in flight at once start one child', async () => {
      const [a, b] = await Promise.all([delegate({ prompt: 'Same job.', brief: 'same' }), delegate({ prompt: 'Same job.', brief: 'same' })]);
      expect([a.json.error, b.json.error].filter((e) => e === 'starting')).toHaveLength(1);
      expect(commands()).toHaveLength(1);
      // --force still runs the same job twice on purpose once nothing is in flight.
      deliverSuperResult(token, commands()[0].id, { ok: true, result: { sessionId: CHILD } });
      await until(async () => !!(await readSuperState(root)).children[CHILD]);
      expect((await delegate({ prompt: 'Same job.' })).json.error).toBe('already_running');
      await delegate({ prompt: 'Same job.', force: true });
      expect(commands()).toHaveLength(2);
    });

    // Field 2026-12-02: a child ended with `super end --force` ran again (reopened before its record
    // said ended) and every delegate of its job, --force too, was refused `already_running`.
    it('an ended child never holds its job, even while a process runs it again', async () => {
      await delegate({ prompt: 'Ended job.', brief: 'ended' });
      deliverSuperResult(token, commands()[0].id, { ok: true, result: { sessionId: CHILD } });
      await until(async () => !!(await readSuperState(root)).children[CHILD]);
      const chat = registerChat({ sessionId: CHILD, conversationId: null, vault: 'acme', mode: 'basic' });
      // Landed (its `starting` entry may outlast the record by a moment): the live child holds it.
      await until(async () => (await delegate({ prompt: 'Ended job.' })).json.error === 'already_running');
      const s = await readSuperState(root);
      s.children[CHILD].endedAt = Date.now();
      writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify(s));
      resetSuperIndex();
      const again = await delegate({ prompt: 'Ended job.' });
      expect(again.json.error).not.toBe('already_running');
      expect(commands()).toHaveLength(2);
      chat.exited();
    });

    it('the window begins opening it as the late wait ends: the server records that child, never starts its own', async () => {
      _setHeadlessChildStartForTests(startsUp as never);
      await delegate({ prompt: 'Race the window.', brief: 'race' });
      const childId = String((commands()[0].args as { childId: string }).childId);
      // The window's spawn took the id (its socket upgraded) but its process is not up yet.
      expect(claimDelegatedChild(childId, 'window')).toBe(true);
      await until(async () => !!(await readSuperState(root)).children[childId], 2_000);
      expect(headless).toHaveLength(0);
      expect(log()).toMatch(/"event":"delegate_late_found"/);
    });

    it('the server started it itself: a window that opens it later is refused, the child runs under the named id', async () => {
      _setHeadlessChildStartForTests(startsUp as never);
      await delegate({ prompt: 'Late window.', brief: 'late' });
      const childId = String((commands()[0].args as { childId: string }).childId);
      await until(async () => !!(await readSuperState(root)).children[childId], 2_000);
      expect(headless).toHaveLength(1);
      expect(headless[0].sessionId).toBe(childId);
      // The late window's spawn of the same id: refused, so no second copy.
      expect(claimDelegatedChild(childId, 'window')).toBe(false);
      expect(claimDelegatedChild(childId, 'headless')).toBe(true);
      expect((await delegate({ prompt: 'Late window.' })).json.error).toBe('already_running');
    });
  });
});
