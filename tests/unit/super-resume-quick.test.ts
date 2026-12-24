/**
 * `super resume` never answers `no_window` while a window merely sleeps (field 2026-12-04: two
 * headless children could not be reopened, "the window could not reopen the child", the app open
 * with its window hidden). Like a delegate, the resume waits a few seconds for the window, then
 * the server reopens the conversation itself:
 *  - a hidden window (frame written, no answer): reopened without the window, an ended child too;
 *  - the frame carries a deadline, so the window that wakes later opens nothing;
 *  - a window that answers in time still reopens it itself, nothing started beside it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-resume-quick-home-`);
});

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { _resetChatRegistry } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { _resetSuperInbox, noteResuming } from '../../src/lib/super/inbox.js';
import { resetCapacityForTests } from '../../src/lib/super/capacity.js';
import { SEND_RESUMING_WAITS, handleSuperVerb, _setDelegateWaitsForTests, _setSendWakePollForTests } from '../../src/server/routes/super.js';
import { deliverSuperResult, deliverWindowResult, mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';
import { _setOpenLogHomeForTests } from '../../src/lib/window-open-log.js';
import { _setHeadlessChildStartForTests } from '../../src/server/headless-child.js';
import { registerLiveChat, unregisterLiveChat, type LiveChatEntry } from '../../src/server/routes/agent-chat-live.js';
import { _resetStartClaimsForTests } from '../../src/lib/super/start-claim.js';
import { STEP_LEFT_TEXT, _resetSuperOutbox, addToOutbox, keepWorkAcrossRelaunch, pumpOutbox, readOutbox } from '../../src/lib/super/outbox.js';

describe('super resume reopens without a sleeping window', () => {
  let dir: string;
  let root: string;
  let token = '';
  /** How the window answers a frame: null = a hidden window, nothing answers. */
  let answer: ((f: Record<string, unknown>) => void) | null = null;
  const frames: Array<Record<string, unknown>> = [];
  const lives: LiveChatEntry[] = [];
  const headless: Array<Record<string, unknown>> = [];

  const liveChat = (id: string): void => {
    const e: LiveChatEntry = {
      conversationId: id, projectRoot: join(dir, 'acme'), busy: true, turnStartedAt: Date.now(), lastTurnEndedAt: null,
      adopt: () => false, supersede: () => () => {}, holder: () => null,
    };
    lives.push(e);
    registerLiveChat(e);
  };
  /** The server's own start comes up at once, under the conversation it resumes. */
  const startsUp = (_ws: unknown, _root: string, opts: Record<string, unknown>) => { headless.push(opts); liveChat(String(opts.resumeId || opts.sessionId)); };

  function transcript(sid: string): void {
    const proj = join(process.env.HOME as string, '.claude', 'projects', 'acme');
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, `${sid}.jsonl`), '{}\n');
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'super-resume-quick-'));
    root = join(dir, 'acme', '_dream_context');
    mkdirSync(join(root, 'state'), { recursive: true });
    frames.length = 0;
    answer = null;
    _resetChatRegistry();
    resetSuperIndex();
    _resetSuperInbox();
    resetWindowControl();
    resetCapacityForTests();
    _resetStartClaimsForTests();
    _setDelegateWaitsForTests({ answerMs: 5_000, graceMs: 5_000, lateMs: 60_000, quickMs: 60, quickGraceMs: 20, marginMs: 0 });
    _setOpenLogHomeForTests(dir);
    _setHeadlessChildStartForTests(startsUp as never);
    token = mintWindowToken({
      send: (f) => { frames.push(f); if (answer && typeof f.id === 'string') { const a = answer; setImmediate(() => a(f)); } return true; },
      vault: 'acme', contextRoot: root, sessionId: 'sup-1', mode: 'super',
    }).token;
    writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({
      ...emptySuperState(), session: 'sup-1', enabled: true,
      children: {
        c1: { sessionId: 'c1', brief: 'plan the board', adopted: false, startedAt: 1, mode: 'plan', model: 'opus', effort: 'high' },
        c2: { sessionId: 'c2', brief: 'hide members', adopted: false, startedAt: 2, mode: 'develop', endedAt: 5 },
      },
    }));
    transcript('c1');
    transcript('c2');
  });
  afterEach(() => {
    _setHeadlessChildStartForTests(null);
    _setSendWakePollForTests(null);
    _resetSuperOutbox();
    rmSync(join(process.env.HOME as string, '.dreamcontext', 'super-outbox'), { recursive: true, force: true });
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
  async function resume(body: Record<string, unknown>, verb = 'resume') {
    const out = { status: 0, json: {} as Record<string, unknown> } as ServerResponse & { status: number; json: Record<string, unknown> };
    (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
    (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
    await handleSuperVerb(req(body), out, { verb });
    return out;
  }
  const commands = () => frames.filter((f) => f.subtype === 'super_command');

  it('a hidden window: reopened by the server within seconds, on its recorded settings, never no_window', async () => {
    const t0 = Date.now();
    const r = await resume({ child: 'c1' });
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(r.status).toBe(200);
    expect(r.json.result).toMatchObject({ child: 'c1', resumed: true });
    // The frame went with a deadline: the window that wakes past it opens nothing.
    const args = commands()[0].args as Record<string, unknown>;
    expect(args).toMatchObject({ child: 'c1', mode: 'plan' });
    expect(typeof args.deadline).toBe('number');
    expect(headless).toHaveLength(1);
    expect(headless[0]).toMatchObject({ resumeId: 'c1', mode: 'plan', model: 'opus', effort: 'high', initialPrompt: '' });
    const s = await readSuperState(root);
    expect(s.children.c1.endedAt).toBeUndefined();
  });

  // Brief 2026-12-24: a `super send` right after a `super resume` that is still coming up.
  it('a send while a resume is on its way starts no second one: kept on disk when it is not up in time', async () => {
    _setSendWakePollForTests(1);
    noteResuming('c1', true);
    try {
      const r = await resume({ child: 'c1', text: 'read devam.md' }, 'send');
      expect(r.json.result).toMatchObject({ child: 'c1', delivered: 'queued', waits: SEND_RESUMING_WAITS });
      expect(headless).toHaveLength(0);
      expect(commands().filter((f) => f.verb === 'resume')).toHaveLength(0);
      expect((await readOutbox(root)).map((i) => [i.child, i.text])).toEqual([['c1', 'read devam.md']]);
      // Review: its next turn is that message, so its idle start is no `done`.
      expect((await readSuperState(root)).children.c1.resuming).toEqual(expect.any(Number));
    } finally { noteResuming('c1', false); }
  });

  it('review: the same for an ENDED child being reopened: kept, never refused as ended nor dropped by the pump', async () => {
    _setSendWakePollForTests(1);
    noteResuming('c2', true);
    try {
      const r = await resume({ child: 'c2', text: 'read devam.md' }, 'send');
      expect(r.json.result).toMatchObject({ child: 'c2', delivered: 'queued' });
      await pumpOutbox(root);
      expect(await readOutbox(root)).toHaveLength(1);
    } finally { noteResuming('c2', false); }
  });

  it('review: a resumed child with a kept "your step runs on" line stays working until that turn runs', async () => {
    await keepWorkAcrossRelaunch(root, ['c1'], Date.now(), STEP_LEFT_TEXT);
    await resume({ child: 'c1' });
    expect((await readSuperState(root)).children.c1).toMatchObject({ row: 'working', resuming: expect.any(Number) });
  });

  it('review: a send kept before the resume wrote an ENDED child back: the resume marks it working on that turn', async () => {
    await addToOutbox(root, 'c2', 'read devam.md', Date.now(), { server: true });
    await resume({ child: 'c2' });
    expect((await readSuperState(root)).children.c2).toMatchObject({ row: 'working', resuming: expect.any(Number) });
  });

  it('review: another turn (his card, a send) does not make the kept step line moot, its own arrival does', async () => {
    await keepWorkAcrossRelaunch(root, ['c1'], Date.now(), STEP_LEFT_TEXT);
    const file = join(dir, 'turns.jsonl');
    const line = (text: string) => `${JSON.stringify({ type: 'user', timestamp: new Date(Date.now() + 1000).toISOString(), message: { role: 'user', content: text } })}\n`;
    const deps = { isIdle: () => false, isChild: () => true, superToken: () => null, transcript: () => file, send: async () => null };
    writeFileSync(file, line('[ran in chat] ok'));
    await pumpOutbox(root, undefined, deps);
    expect(await readOutbox(root)).toHaveLength(1);
    writeFileSync(file, line('[ran in chat] ok') + line(STEP_LEFT_TEXT));
    await pumpOutbox(root, undefined, deps);
    expect(await readOutbox(root)).toEqual([]);
  });

  it('a send while a resume is on its way goes in as usual once the child is up', async () => {
    _setSendWakePollForTests(20);
    noteResuming('c1', true);
    setTimeout(() => { liveChat('c1'); noteResuming('c1', false); }, 40);
    answer = (f) => {
      if (f.verb === 'send') deliverWindowResult(token, f.id, { ok: true, result: { delivered: 'sent' } });
    };
    const r = await resume({ child: 'c1', text: 'read devam.md' }, 'send');
    expect(r.json.result).toMatchObject({ child: 'c1', delivered: 'sent' });
    expect(headless).toHaveLength(0);
    expect(await readOutbox(root)).toEqual([]);
  });

  it('an ended (gone) child is reopened the same way', async () => {
    const r = await resume({ child: 'c2' });
    expect(r.status).toBe(200);
    expect(r.json.result).toMatchObject({ child: 'c2', resumed: true });
    expect(headless).toHaveLength(1);
    expect(headless[0]).toMatchObject({ resumeId: 'c2', mode: 'develop' });
    const s = await readSuperState(root);
    expect(s.children.c2.endedAt).toBeUndefined();
  });

  it('a window that answers `expired` (it read the frame past its deadline) gets the server\'s start', async () => {
    answer = (f) => deliverSuperResult(token, f.id, { ok: false, error: 'expired' });
    const r = await resume({ child: 'c1' });
    expect(r.status).toBe(200);
    expect(headless).toHaveLength(1);
  });

  it('a window that answers in time reopens it itself: nothing started beside it', async () => {
    answer = (f) => { liveChat('c1'); deliverSuperResult(token, f.id, { ok: true, result: { sessionId: 'c1', mode: 'plan' } }); };
    const r = await resume({ child: 'c1' });
    expect(r.status).toBe(200);
    expect(r.json.result).toMatchObject({ resumed: true });
    expect(headless).toHaveLength(0);
  });

  it('a window refusal of its own (not a sleep) is still reported, nothing started', async () => {
    answer = (f) => deliverSuperResult(token, f.id, { ok: false, error: 'tabs_full' });
    const r = await resume({ child: 'c1' });
    expect(r.status).toBe(502);
    expect(r.json.error).toBe('tabs_full');
    expect(headless).toHaveLength(0);
  });
});
