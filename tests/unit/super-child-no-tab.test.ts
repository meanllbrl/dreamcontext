/**
 * A child the server runs while the window has NO TAB for it (field 2026-12-23): a member's Super
 * handed off to a fresh session, a child its old session started read `background` in
 * `super state`, and every `super send` answered "no such child in this window". Whose child it is
 * comes from the record; whether it runs, from the server's registry; the window only draws it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-end-home-`);
});

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createAgent } from '../../src/lib/agents/store.js';
import { _resetChatRegistry, registerChat, registerCrewHandle } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex, superRecordPath, withSuperState } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { _resetSuperInbox } from '../../src/lib/super/inbox.js';
import { _setSendWakePollForTests, handleSuperVerb } from '../../src/server/routes/super.js';
import { deliverSuperResult, deliverWindowResult, mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';
import { _resetChatParkForTests, registerParkable } from '../../src/server/chat-park.js';

const MEMBER = 'm:writer' as const;
const OLD = '11111111-0000-4000-8000-000000000001';
const FRESH = '22222222-0000-4000-8000-000000000002';
const MAIN = '33333333-0000-4000-8000-000000000003';
const KID = '7805e543-0000-4000-8000-000000000004';
const MAINS_KID = '5e536d3c-0000-4000-8000-000000000005';
const NO_TAB = 'no such child in this window';

const child = (sid: string) => ({ sessionId: sid, brief: 'work', adopted: false, startedAt: 1, mode: 'develop' as const });

let dir: string;
let root: string;
let token = '';
let frames: Array<Record<string, unknown>> = [];
let turns: string[] = [];
let settings: unknown[] = [];
let refusal = NO_TAB;
let background = 0;
let offs: Array<() => void> = [];

function req(body: unknown): IncomingMessage {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(r, { headers: { host: '127.0.0.1:4173', 'x-dreamcontext-window-token': token }, socket: { remoteAddress: '127.0.0.1' }, method: 'POST', url: '/' });
  setImmediate(() => { (r as unknown as PassThrough).end(JSON.stringify(body)); });
  return r;
}
async function verb(name: string, body: Record<string, unknown>) {
  const out = { status: 0, json: {} as Record<string, unknown> };
  const res = { writeHead: (s: number) => { out.status = s; }, setHeader: () => undefined, end: (b?: string) => { out.json = b ? JSON.parse(b) : {}; } };
  await handleSuperVerb(req(body), res as unknown as ServerResponse, { verb: name });
  return out;
}

/** The child's process as the server holds it: in the registry, with its crew handle. */
function run(sid: string): void {
  const h = registerChat({ sessionId: sid, conversationId: null, vault: 'acme', mode: 'develop' });
  const offHandle = registerCrewHandle(sid, {
    sendServerTurn: (text) => { turns.push(text); return true; },
    applySetting: (s) => { settings.push(s); return true; },
  });
  const offPark = registerParkable({
    id: sid, kind: 'chat', projectRoot: dirname(root), exempt: () => null, busy: () => false, asking: () => false,
    backgroundTasks: () => background, backgroundAgents: () => 0, idleSince: () => 0, focusedAt: () => 0,
    park: async () => { h.exited(); return 'drained'; },
  });
  offs.push(offHandle, offPark);
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'super-end-'));
  root = join(dir, 'acme', '_dream_context');
  frames = []; turns = []; settings = []; offs = []; refusal = NO_TAB; background = 0;
  _resetChatRegistry(); resetSuperIndex(); _resetSuperInbox(); resetWindowControl(); _resetChatParkForTests();
  _setSendWakePollForTests(5);
  vi.stubEnv('DREAMCONTEXT_DESKTOP', '1');
  mkdirSync(join(root, 'automations'), { recursive: true });
  mkdirSync(dirname(superRecordPath(root, MEMBER)), { recursive: true });
  createAgent(root, { slug: 'writer', title: 'Writer', prompt: 'Write.' }, { approve: { now: new Date() } });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: MAIN, enabled: true, children: { [MAINS_KID]: child(MAINS_KID) } }));
  await readSuperState(root);
  await withSuperState(root, MEMBER, (s) => { s.session = OLD; s.enabled = true; s.children[KID] = child(KID); });
  // The hand-over: a fresh session takes the record, the children stay in it.
  await withSuperState(root, MEMBER, (s) => { s.session = FRESH; });
  token = mintWindowToken({
    send: (frame) => {
      frames.push(frame);
      if (typeof frame.id !== 'string') return true;
      if (frame.subtype === 'window_command') setImmediate(() => deliverWindowResult(token, frame.id as string, { ok: false, error: refusal }));
      else {
        // The window reopens a child: its process is up again.
        if (frame.verb === 'resume') registerChat({ sessionId: KID, conversationId: null, vault: 'acme', mode: 'plan' });
        setImmediate(() => deliverSuperResult(token, frame.id as string, { ok: true, result: { sessionId: KID, ...((frame.args ?? {}) as object) } }));
      }
      return true;
    },
    vault: 'acme', contextRoot: root, sessionId: FRESH, mode: 'super', superId: MEMBER,
  }).token;
});
afterEach(() => {
  for (const off of offs) off();
  _setSendWakePollForTests(null);
  vi.unstubAllEnvs();
  _resetChatParkForTests();
  rmSync(dir, { recursive: true, force: true });
});

const transcript = (sid: string): void => {
  const proj = join(process.env.HOME as string, '.claude', 'projects', 'acme');
  mkdirSync(proj, { recursive: true });
  writeFileSync(join(proj, `${sid}.jsonl`), '{}\n');
};

describe('after a hand-over, a running child with no tab in the window', () => {
  it('is listed by state and hears `super send` from the server', async () => {
    run(KID);
    const st = await verb('state', {});
    expect(Object.keys((st.json.result as { children: object }).children)).toEqual([KID]);
    const r = await verb('send', { child: KID, text: 'one more thing', keep: true });
    expect(r.json).toMatchObject({ ok: true, result: { child: KID, via: 'server' } });
    expect(turns).toEqual(['one more thing']);
    // Never woken: it runs.
    expect(frames.filter((f) => f.subtype === 'super_command')).toHaveLength(0);
  });

  it.each([
    'only a child of the handed-over Super Agent can be sent to',
    'that tab is not running the child it names',
    `no tab "${KID}" in this window; run \`dreamcontext window state\``,
  ])('the window\'s other stale answers reach it too: %s', async (error) => {
    run(KID);
    refusal = error;
    expect((await verb('send', { child: KID.slice(0, 8), text: 'hi', keep: true })).json.ok).toBe(true);
    expect(turns).toEqual(['hi']);
  });

  it('a refusal that is not about the tab is still a refusal', async () => {
    run(KID);
    refusal = 'the Super Agent cannot send to itself';
    expect((await verb('send', { child: KID, text: 'hi' })).json).toMatchObject({ ok: false, error: refusal });
    expect(turns).toEqual([]);
  });

  it('update: model and effort are switched in its process', async () => {
    run(KID);
    const r = await verb('update', { child: KID, model: 'opus', effort: 'low' });
    expect(r.json).toMatchObject({ ok: true, result: { applied: { model: { via: 'server' }, effort: { via: 'server' } } } });
    expect(settings).toEqual([{ model: 'opus' }, { effort: 'low' }]);
    expect((await readSuperState(root, MEMBER)).children[KID]).toMatchObject({ model: 'opus', effort: 'low' });
  });

  it('update --mode: the idle child is stopped and resumed on the new mode', async () => {
    run(KID);
    transcript(KID);
    const r = await verb('update', { child: KID, mode: 'plan' });
    expect(r.json).toMatchObject({ ok: true, result: { applied: { mode: { via: 'server', restarted: true } } } });
    expect(frames.find((f) => f.verb === 'resume')?.args).toMatchObject({ child: KID, mode: 'plan' });
    const ch = (await readSuperState(root, MEMBER)).children[KID];
    expect(ch.mode).toBe('plan');
    expect(ch.endedAt).toBeUndefined();
  });

  it('update --mode with an effort restarts once, sends no live effort, and never closes the child', async () => {
    run(KID);
    transcript(KID);
    // An open owner card and a promised reply: an end would close both.
    await withSuperState(root, MEMBER, (s) => {
      s.queue.push({ id: 'q-card', sessionId: KID, kind: 'question', state: 'escalated', requestId: 'r1', createdAt: 1 });
    });
    const r = await verb('update', { child: KID, mode: 'plan', effort: 'low' });
    expect(r.json).toMatchObject({ ok: true, result: { applied: { effort: { restarted: true }, mode: { restarted: true } } } });
    expect(settings).toEqual([]);
    expect(frames.filter((f) => f.verb === 'resume')).toHaveLength(1);
    expect(frames.find((f) => f.verb === 'resume')?.args).toMatchObject({ mode: 'plan', effort: 'low' });
    const s = await readSuperState(root, MEMBER);
    expect(s.children[KID]).toMatchObject({ mode: 'plan', effort: 'low' });
    expect(s.queue.some((q) => q.kind === 'ended')).toBe(false);
  });

  it('update --mode waits for background work: nothing is stopped', async () => {
    background = 1;
    run(KID);
    transcript(KID);
    expect((await verb('update', { child: KID, mode: 'plan' })).json).toMatchObject({ error: 'background' });
    expect(frames.filter((f) => f.verb === 'resume')).toHaveLength(0);
    expect((await readSuperState(root, MEMBER)).children[KID].mode).toBe('develop');
  });

  it('resume says it runs, end ends it', async () => {
    run(KID);
    expect((await verb('resume', { child: KID })).json).toMatchObject({ ok: true, result: { child: KID, running: true } });
    expect((await verb('end', { children: [KID] })).json).toMatchObject({ ok: true, result: { ended: [KID] } });
  });
});

describe('a child of another Super stays refused, and the line says whose it is', () => {
  it.each(['send', 'update', 'resume', 'read', 'answer'])('%s', async (name) => {
    run(MAINS_KID);
    for (const id of [MAINS_KID, MAINS_KID.slice(0, 8)]) {
      const r = await verb(name, { child: id, text: 'x', model: 'opus', requestId: 'q', choices: ['a'] });
      expect(r.status).toBe(409);
      expect(r.json.error).toBe('other_super');
      expect(String(r.json.message)).toContain("the project's own Super Agent");
    }
    expect(turns).toEqual([]);
  });

  it('end and allow', async () => {
    const e = await verb('end', { children: [MAINS_KID] });
    expect(e.json).toMatchObject({ error: 'other_super' });
    const a = await verb('allow', { child: MAINS_KID, requestId: 'q' });
    expect(a.json.error).toBe('not_your_child');
    expect(String(a.json.message)).toContain("the project's own Super Agent");
  });

  it('an id nobody holds is still unknown_child', async () => {
    expect((await verb('send', { child: 'deadbeef-0000-4000-8000-000000000009', text: 'x' })).json.error).toBe('unknown_child');
  });
});
