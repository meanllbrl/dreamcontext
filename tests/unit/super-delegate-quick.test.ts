/**
 * `super delegate` never waits on a sleeping window (owner, 2026-11-30: "pencere bekleme şimdi
 * başla"). Field: every delegate that day answered `pending` after 35 s and started minutes later;
 * window-open.log showed a HIDDEN window reads the frame only when WebKit wakes its page.
 *  - a job the server can start itself waits a few seconds, then starts without the window,
 *    under the id it named; the agent hears `started`, never `pending`;
 *  - the window that wakes later opens nothing (past its deadline, the id is the server's);
 *  - a window that began opening it just before owns the child: recorded, never twinned;
 *  - a failed start says NOT STARTED and keeps the job in the pool;
 *  - a window that answers in time still opens the child itself.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-quick-home-`);
});

import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import { _resetStartClaimsForTests, claimDelegatedChild } from '../../src/lib/super/start-claim.js';
import { mintPrompt, redeemPromptToken, sanitizePrompt } from '../../src/server/routes/agent-spawn-shared.js';
import { delegatePromptToken } from '../../dashboard/src/components/sleepy/super/superHandover.js';

const until = async (cond: () => Promise<boolean> | boolean, ms = 3_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await cond()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error('condition never held');
};

describe('super delegate starts without a sleeping window', () => {
  let dir: string;
  let root: string;
  let token = '';
  const frames: Array<Record<string, unknown>> = [];
  const lives: LiveChatEntry[] = [];
  const headless: Array<Record<string, unknown>> = [];

  const liveChat = (id: string): LiveChatEntry => {
    const e: LiveChatEntry = {
      conversationId: id, projectRoot: join(dir, 'acme'), busy: true, turnStartedAt: Date.now(), lastTurnEndedAt: null,
      adopt: () => false, supersede: () => () => {}, holder: () => null,
    };
    lives.push(e);
    registerLiveChat(e);
    return e;
  };
  /** The server's own start comes up at once (it registers the child like the real spawn). */
  const startsUp = (_ws: unknown, _root: string, opts: Record<string, unknown>) => { headless.push(opts); liveChat(String(opts.sessionId)); };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'super-quick-'));
    root = join(dir, 'acme', '_dream_context');
    mkdirSync(join(root, 'state'), { recursive: true });
    frames.length = 0;
    _resetChatRegistry();
    resetSuperIndex();
    _resetSuperInbox();
    resetWindowControl();
    resetCapacityForTests();
    _resetStartClaimsForTests();
    // The quick wait is 60 ms here; the late wait (for --tool jobs) stays long, to prove it is unused.
    _setDelegateWaitsForTests({ answerMs: 5_000, graceMs: 5_000, lateMs: 60_000, quickMs: 60, quickGraceMs: 20, marginMs: 0 });
    _setOpenLogHomeForTests(dir);
    _setHeadlessChildStartForTests(startsUp as never);
    // A hidden window: the frame is written, nothing answers unless a test says so.
    token = mintWindowToken({ send: (f) => { frames.push(f); return true; }, vault: 'acme', contextRoot: root, sessionId: 'sup-1', mode: 'super' }).token;
    writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: 'sup-1', enabled: true }));
  });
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

  it('no answer in the quick wait: started at once without the window, under the named id; never pending', async () => {
    const t0 = Date.now();
    const r = await delegate({ prompt: 'Build the export.', brief: 'export', mode: 'develop' });
    const took = Date.now() - t0;
    expect(r.status).toBe(200);
    expect(r.json.result).toMatchObject({ started: true, headless: true });
    expect(r.json.result).not.toHaveProperty('pending');
    // Answered after the quick wait, not the old 35 s (here: 80 ms of waits, far under 5 s).
    expect(took).toBeLessThan(2_000);
    const childId = String((commands()[0].args as { childId: string }).childId);
    expect(headless).toHaveLength(1);
    expect(headless[0].sessionId).toBe(childId);
    expect(String(headless[0].initialPrompt)).toMatch(/Build the export\./);
    const s = await readSuperState(root);
    expect(s.children[childId]).toMatchObject({ brief: 'export', mode: 'develop' });
    expect(s.pool).toEqual([]);
    expect(log()).toMatch(/"event":"delegate_headless","superId":"main","quick":true/);
  });

  it('the window that wakes later opens nothing: its frame is past its deadline and the id is taken', async () => {
    await delegate({ prompt: 'Sort the inbox.', brief: 'inbox' });
    const args = commands()[0].args as { childId: string; deadline: number };
    // No late wait (here 60 s): the window refuses the frame once the quick wait is over.
    expect(args.deadline).toBeLessThan(Date.now());
    // Its late answer is heard by nobody, and its spawn of the same id is refused.
    expect(deliverSuperResult(token, commands()[0].id, { ok: true, result: { sessionId: args.childId } })).toBe(false);
    expect(claimDelegatedChild(args.childId, 'window')).toBe(false);
    expect(Object.keys((await readSuperState(root)).children)).toEqual([args.childId]);
  });

  it('a window that reads the frame just past its deadline answers `expired`: started without it, never lost', async () => {
    _setDelegateWaitsForTests({ answerMs: 5_000, graceMs: 5_000, lateMs: 60_000, quickMs: 60, quickGraceMs: 2_000, marginMs: 0 });
    const answer = until(() => commands().length > 0).then(() => deliverSuperResult(token, commands()[0].id, { ok: false, error: 'expired' }));
    const [r] = await Promise.all([delegate({ prompt: 'Read late.', brief: 'late' }), answer]);
    expect(r.status).toBe(200);
    expect(r.json.result).toMatchObject({ started: true, headless: true });
    const childId = String((commands()[0].args as { childId: string }).childId);
    expect(headless.map((h) => h.sessionId)).toEqual([childId]);
    expect((await readSuperState(root)).children[childId]).toBeTruthy();
  });

  it('a window that began opening it just before owns the child: recorded, the server starts none', async () => {
    _setHeadlessChildStartForTests(null);
    // The window's spawn takes the id as the frame arrives (before the quick wait ends).
    const p = delegate({ prompt: 'Race the window.', brief: 'race' });
    await until(() => commands().length > 0);
    const childId = String((commands()[0].args as { childId: string }).childId);
    expect(claimDelegatedChild(childId, 'window')).toBe(true);
    const r = await p;
    expect(r.status).toBe(200);
    expect(headless).toHaveLength(0);
    expect((await readSuperState(root)).children[childId]).toBeTruthy();
    expect(log()).toMatch(/"event":"delegate_quick_found"/);
  });

  it('a window that answers in time still opens the child itself (no server start)', async () => {
    _setDelegateWaitsForTests({ answerMs: 5_000, graceMs: 5_000, lateMs: 60_000, quickMs: 2_000, quickGraceMs: 20, marginMs: 0, liveMs: 0 });
    const answer = until(() => commands().length > 0).then(() => deliverSuperResult(token, commands()[0].id, { ok: true, result: { sessionId: 'window-child', got: Date.now(), hidden: false } }));
    const [r] = await Promise.all([delegate({ prompt: 'Open in the window.', brief: 'win' }), answer]);
    expect(r.status).toBe(200);
    expect(headless).toHaveLength(0);
    expect((await readSuperState(root)).children['window-child']).toBeTruthy();
  });

  it('the frame carries the prompt\'s token, minted by the server: the window opens the child with no request of its own (field 2026-12-16)', async () => {
    _setDelegateWaitsForTests({ answerMs: 5_000, graceMs: 5_000, lateMs: 60_000, quickMs: 2_000, quickGraceMs: 20, marginMs: 0, liveMs: 0 });
    const answer = until(() => commands().length > 0).then(() => deliverSuperResult(token, commands()[0].id, { ok: true, result: { sessionId: 'window-child', got: Date.now(), hidden: true } }));
    const [r] = await Promise.all([delegate({ prompt: 'A brief long enough to need a token. '.repeat(400), brief: 'tok' }), answer]);
    expect(r.status).toBe(200);
    const args = commands()[0].args as { prompt: string; promptToken?: string };
    expect(args.promptToken).toMatch(/^[0-9a-f-]{36}$/);
    expect(delegatePromptToken(args)).toBe(args.promptToken);
    // Redeemed once, in this project, for the very prompt the frame names.
    expect(redeemPromptToken(args.promptToken!, 'acme')).toBe(sanitizePrompt(args.prompt));
    expect(redeemPromptToken(args.promptToken!, 'acme')).toBeNull();
  });

  it('a delegate\'s token lives as long as the window may open the child, past the usual 2 minutes (review r1)', () => {
    const now = Date.now();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      const m = mintPrompt('acme', 'the brief', 160_000);
      const plain = mintPrompt('acme', 'the brief');
      spy.mockReturnValue(now + 150_000);
      expect(redeemPromptToken('token' in m ? m.token : '', 'acme')).toBe('the brief');
      expect(redeemPromptToken('token' in plain ? plain.token : '', 'acme')).toBeNull();
    } finally { spy.mockRestore(); }
  });

  it('the start without a window fails: NOT STARTED, the job waits in the pool with the reason', async () => {
    _setHeadlessChildStartForTests((() => { throw new Error('no spawn'); }) as never);
    const r = await delegate({ prompt: 'Check the logs.', brief: 'logs' });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('not_started');
    expect(String(r.json.message)).toMatch(/^NOT STARTED/);
    const s = await readSuperState(root);
    expect(Object.keys(s.children)).toEqual([]);
    expect(s.pool).toHaveLength(1);
    expect(s.pool[0].note).toMatch(/start without a window failed/);
    expect(r.json).toMatchObject({ pooled: s.pool[0].id });
    // Freed: the same job may be started again from the pool.
    expect((await delegate({ from: s.pool[0].id })).json.error).not.toBe('starting');
  });

  it('the shipped wait is a few seconds: under 6 s from the call to a started child', async () => {
    _setDelegateWaitsForTests(null);
    const t0 = Date.now();
    const r = await delegate({ prompt: 'Shipped wait.', brief: 'shipped' });
    const took = Date.now() - t0;
    expect(r.json.result).toMatchObject({ started: true, headless: true });
    expect(took).toBeGreaterThanOrEqual(4_000);
    expect(took).toBeLessThan(6_000);
  }, 10_000);
});
