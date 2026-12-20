/**
 * `super delegate` answers in a few seconds (plan delegate-hiz, owner 2026-12-17: the Super sat
 * 2 min 48 s in one delegate call and could not answer him). A start that runs past the budget:
 *  - answers `started: "starting"` with its step at once, and goes on in the background;
 *  - is listed under `starting` in `super state` until it lands, then is a child as before;
 *  - several in one turn run side by side, each answered at once;
 *  - one that does not land comes back as ONE `start-failed` event naming what happened;
 *  - one that ends inside the budget answers exactly as before (its own answer, forwarded).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-detach-home-`);
});
// This Mac's Claude is signed in here: a fake HOME with no login would weigh a move to another tool
// (model-bilgisi), reading the tool registry on the timed path this file measures.
vi.mock('../../src/lib/super/tools-block.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/super/tools-block.js')>()),
  claudeSignedIn: () => true,
}));

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { _resetChatRegistry } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { _resetSuperInbox } from '../../src/lib/super/inbox.js';
import { resetCapacityForTests } from '../../src/lib/super/capacity.js';
import { handleSuperVerb, _setDelegateWaitsForTests } from '../../src/server/routes/super.js';
import { deliverSuperResult, mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';
import { _setOpenLogHomeForTests } from '../../src/lib/window-open-log.js';
import { _setHeadlessChildStartForTests } from '../../src/server/headless-child.js';
import { registerLiveChat, unregisterLiveChat, type LiveChatEntry } from '../../src/server/routes/agent-chat-live.js';
import { _resetStartClaimsForTests } from '../../src/lib/super/start-claim.js';
import { _setDetachMsForTests, startLanded } from '../../src/server/super-detach.js';

const until = async (cond: () => Promise<boolean> | boolean, ms = 5_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await cond()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error('condition never held');
};

describe('super delegate hands its slow part to the background', () => {
  let dir: string;
  let root: string;
  let token = '';
  const frames: Array<Record<string, unknown>> = [];
  const lives: LiveChatEntry[] = [];

  const startsUp = (_ws: unknown, _root: string, opts: Record<string, unknown>) => {
    const e: LiveChatEntry = {
      conversationId: String(opts.sessionId), projectRoot: join(dir, 'acme'), busy: true, turnStartedAt: Date.now(), lastTurnEndedAt: null,
      adopt: () => false, supersede: () => () => {}, holder: () => null,
    };
    lives.push(e);
    registerLiveChat(e);
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'super-detach-'));
    root = join(dir, 'acme', '_dream_context');
    mkdirSync(join(root, 'state'), { recursive: true });
    frames.length = 0;
    _resetChatRegistry();
    resetSuperIndex();
    _resetSuperInbox();
    resetWindowControl();
    resetCapacityForTests();
    _resetStartClaimsForTests();
    // A hidden window: the server starts the child itself after 1.5 s; the Super's call may hold 50 ms.
    _setDelegateWaitsForTests({ answerMs: 5_000, graceMs: 5_000, lateMs: 60_000, quickMs: 1_500, quickGraceMs: 20, marginMs: 0 });
    _setDetachMsForTests(50);
    _setOpenLogHomeForTests(dir);
    _setHeadlessChildStartForTests(startsUp as never);
    token = mintWindowToken({ send: (f) => { frames.push(f); return true; }, vault: 'acme', contextRoot: root, sessionId: 'sup-1', mode: 'super' }).token;
    writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: 'sup-1', enabled: true }));
  });
  afterEach(() => {
    _setHeadlessChildStartForTests(null);
    for (const e of lives.splice(0)) unregisterLiveChat(e);
    _setDelegateWaitsForTests(null);
    _setDetachMsForTests(null);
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
  async function verb(name: string, body: Record<string, unknown>) {
    const out = { status: 0, json: {} as Record<string, unknown> } as ServerResponse & { status: number; json: Record<string, unknown> };
    (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
    (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
    await handleSuperVerb(req(body), out, { verb: name });
    return out;
  }
  const delegate = (body: Record<string, unknown>) => verb('delegate', { model: 'sonnet', ...body });
  const commands = () => frames.filter((f) => f.subtype === 'super_command');

  it('a slow start answers `starting` at once, shows in `super state`, then lands as a child', async () => {
    const t0 = Date.now();
    const r = await delegate({ prompt: 'Build the export.', brief: 'export' });
    expect(Date.now() - t0).toBeLessThan(1_200);
    expect(r.status).toBe(200);
    expect(r.json.result).toMatchObject({ started: 'starting', step: 'opening' });
    expect(String((r.json.result as { do: string }).do)).toMatch(/it did not start: delegate it again/);
    expect(String((r.json.result as { do: string }).do)).toMatch(/do NOT wait/);
    const st = await verb('state', {});
    const starting = (st.json.result as { starting?: Array<Record<string, unknown>> }).starting ?? [];
    expect(starting).toHaveLength(1);
    expect(starting[0]).toMatchObject({ verb: 'delegate', step: 'opening' });
    await until(async () => Object.keys((await readSuperState(root)).children).length === 1);
    await until(async () => !(((await verb('state', {})).json.result as { starting?: unknown[] }).starting));
    const s = await readSuperState(root);
    expect(s.queue.filter((q) => q.kind === 'start-failed')).toEqual([]);
  });

  it('three delegates in one turn: each answered at once, all three run side by side', async () => {
    const t0 = Date.now();
    const rs = [];
    for (const n of ['one', 'two', 'three']) rs.push(await delegate({ prompt: `Job ${n}.`, brief: n }));
    expect(Date.now() - t0).toBeLessThan(1_400);
    for (const r of rs) expect(r.json.result).toMatchObject({ started: 'starting' });
    // All three frames went out before any started: none waited on another.
    expect(commands()).toHaveLength(3);
    await until(async () => Object.keys((await readSuperState(root)).children).length === 3);
  });

  it('a start that does not land comes back as ONE start-failed event naming the refusal', async () => {
    // The window answers late with its own refusal (no server start for a refused frame).
    _setDelegateWaitsForTests({ answerMs: 2_000, graceMs: 100, lateMs: 0, quick: false, marginMs: 0 });
    const r = await delegate({ prompt: 'Open a tab.', brief: 'tabs' });
    expect(r.json.result).toMatchObject({ started: 'starting' });
    await until(() => commands().length > 0);
    deliverSuperResult(token, commands()[0].id, { ok: false, error: 'tabs_full' });
    await until(async () => (await readSuperState(root)).queue.some((q) => q.kind === 'start-failed'));
    const items = (await readSuperState(root)).queue.filter((q) => q.kind === 'start-failed');
    expect(items).toHaveLength(1);
    expect(items[0].sessionId).toBe('sup-1');
    expect(items[0].text).toMatch(/delegate "tabs" did NOT start: tabs_full/);
  });

  it('a start that lands with something to say (still opening) tells it in one event (review r3)', async () => {
    // No quick start, a short answer wait, a long late wait: the answer is `pending`.
    _setDelegateWaitsForTests({ answerMs: 200, graceMs: 50, lateMs: 60_000, quick: false, marginMs: 0 });
    const r = await delegate({ prompt: 'Open slowly.', brief: 'slow' });
    expect(r.json.result).toMatchObject({ started: 'starting' });
    await until(async () => (await readSuperState(root)).queue.some((q) => q.kind === 'start-failed'));
    const items = (await readSuperState(root)).queue.filter((q) => q.kind === 'start-failed');
    expect(items).toHaveLength(1);
    expect(items[0].text).toMatch(/delegate "slow" is still opening, and its answer says: NOT STARTED YET/);
  });

  it('a start that ends inside the budget answers exactly as before', async () => {
    _setDetachMsForTests(5_000);
    _setDelegateWaitsForTests({ answerMs: 5_000, graceMs: 5_000, lateMs: 60_000, quickMs: 30, quickGraceMs: 10, marginMs: 0 });
    const r = await delegate({ prompt: 'Quick one.', brief: 'quick' });
    expect(r.json.result).toMatchObject({ started: true, headless: true });
  });

  it('startLanded: a refusal, a child that did not start or one with no card is not landed', () => {
    const c = (status: number, j: unknown) => ({ status, body: JSON.stringify(j) });
    expect(startLanded(c(200, { ok: true, result: { sessionId: 'a', started: true, card: 'opened' } }))).toBe(true);
    expect(startLanded(c(200, { ok: true, result: { started: false, pending: true } }))).toBe(true);
    expect(startLanded(c(409, { ok: false, error: 'held' }))).toBe(false);
    expect(startLanded(c(200, { ok: true, result: { started: 'unverified' } }))).toBe(false);
    expect(startLanded(c(200, { ok: true, result: { sessionId: 'a', card: 'not_opened' } }))).toBe(false);
    expect(startLanded(c(200, { ok: true, result: { child: 'a', resumed: false } }))).toBe(false);
    expect(startLanded(c(200, { ok: true, result: { child: 'a', resumed: false, running: true, card: 'opened' } }))).toBe(true);
  });
});
