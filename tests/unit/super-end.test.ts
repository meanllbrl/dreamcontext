/**
 * `super end` and `super resume` through the real route (task super-agent-bir-alt-sohbeti-…):
 *
 *  - end parks the child with `end` (the window closes its tab, so no relaunch restores it) via
 *    the ONE park primitive (`parkChat`), then records it ended: card gone, open queue items
 *    done, a done `ended` item (who, when, last brief), out of the event index.
 *  - working / asking / a background agent refuse it (409, nothing changes); background SHELLS
 *    it left open are closed with it and listed (owner 2026-12-03); `--force` passes the
 *    owner's word down; the owner's own (adopted) chat needs `--force`; unknown ids are 404.
 *  - `--idle` lists, `--idle --yes` ends the listed ones.
 *  - resume reopens the same conversation through the window with the recorded mode, model and
 *    effort, clears `endedAt` and brings the card back; `send` to an ended child is refused.
 *  - update changes a running child through the window's own model, effort and mode verbs into
 *    its tab (model and effort first), records it, and refuses an ended, stopped or adopted one.
 *  - adopt makes an open chat of the vault a child on the owner's word (`--force`), never the
 *    super, another mode's chat, another vault's or a closed one.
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
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { _resetChatRegistry, registerChat, type ChatHandle } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex, superEntry } from '../../src/lib/super/store.js';
import { MAX_ENDED_CHILDREN, emptySuperState, type SuperState } from '../../src/lib/super/types.js';
import { _resetSuperInbox, noteChatStarted } from '../../src/lib/super/inbox.js';
import { handleSuperEnd, handleSuperVerb } from '../../src/server/routes/super.js';
import { handleWindowCommand } from '../../src/server/routes/window-control.js';
import { deliverSuperResult, deliverWindowResult, mintWindowToken, resetWindowControl, type WindowResult } from '../../src/lib/window-control.js';
import { _resetChatParkForTests, registerParkable, type ParkOptions, type ParkOutcome } from '../../src/server/chat-park.js';

let dir: string;
let root: string;
const SUPER = 'sup-1';
const frames: Array<Record<string, unknown>> = [];
let token = '';
/** How the mock window answers a `window_command` (the verbs `super update` travels as). */
let windowAnswer: (frame: Record<string, unknown>) => WindowResult = () => ({ ok: true, result: {} });
const savedDesktop = process.env.DREAMCONTEXT_DESKTOP;

const card = (sid: string) => ({ id: `chat-${sid}`, kind: 'chat' as const, ref: sid, shape: 'tall' as const, place: 'float' as const });

function makeVault(state: Partial<SuperState> = {}): void {
  root = join(dir, 'acme', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({
    ...emptySuperState(), session: SUPER, enabled: true,
    children: {
      c1: { sessionId: 'c1', brief: 'db work', adopted: false, startedAt: 1, mode: 'develop', model: 'haiku', effort: 'low' },
      c2: { sessionId: 'c2', brief: 'docs', adopted: false, startedAt: 2 },
      own: { sessionId: 'own', brief: 'the owner\'s chat', adopted: true, startedAt: 3 },
    },
    containers: [card('c1'), card('c2'), card('own')],
    ...state,
  }));
  token = mintWindowToken({
    send: (frame) => {
      frames.push(frame);
      if (typeof frame.id !== 'string') return true;
      if (frame.subtype === 'window_command') setImmediate(() => deliverWindowResult(token, frame.id, windowAnswer(frame)));
      else setImmediate(() => deliverSuperResult(token, frame.id, { ok: true, result: { sessionId: 'c1' } }));
      return true;
    },
    vault: 'acme', contextRoot: root, sessionId: SUPER, mode: 'super',
  }).token;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'super-end-'));
  frames.length = 0;
  windowAnswer = () => ({ ok: true, result: {} });
  _resetChatRegistry();
  resetSuperIndex();
  _resetSuperInbox();
  resetWindowControl();
  _resetChatParkForTests();
  process.env.DREAMCONTEXT_DESKTOP = '1';
});
afterEach(() => {
  if (savedDesktop === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = savedDesktop;
  _resetChatParkForTests();
  rmSync(dir, { recursive: true, force: true });
});

function req(body: unknown, headers: Record<string, string> = {}): IncomingMessage {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(r, { headers: { host: '127.0.0.1:4173', ...headers }, socket: { remoteAddress: '127.0.0.1' }, method: 'POST', url: '/' });
  setImmediate(() => { (r as unknown as PassThrough).end(JSON.stringify(body)); });
  return r;
}
function res(): ServerResponse & { status: number; json: Record<string, unknown> } {
  const out = { status: 0, json: {} as Record<string, unknown> } as ServerResponse & { status: number; json: Record<string, unknown> };
  (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
  (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
  return out;
}
async function verb(name: string, body: Record<string, unknown>) {
  const r = res();
  await handleSuperVerb(req(body, { 'x-dreamcontext-window-token': token }), r, { verb: name });
  return r;
}

/** A running child: registered in the chat registry and as a parkable whose answer we pick. */
function live(sid: string, o: { busy?: boolean; asking?: boolean; background?: number; agents?: number; answer?: ParkOutcome } = {}) {
  const calls: Array<{ reason: string; opts?: ParkOptions }> = [];
  const h: ChatHandle = registerChat({ sessionId: sid, conversationId: null, vault: 'acme', mode: 'basic' });
  registerParkable({
    id: sid, kind: 'chat', projectRoot: dir,
    exempt: () => null, busy: () => !!o.busy, asking: () => !!o.asking,
    backgroundTasks: () => o.background ?? 0, backgroundAgents: () => o.agents ?? 0, idleSince: () => 0, focusedAt: () => 0,
    park: async (reason, opts) => { calls.push({ reason, opts }); return o.answer ?? 'parked'; },
  });
  return { h, calls };
}

describe('super end', () => {
  it('ends an idle child through the park primitive with `end`, and records it ended', async () => {
    // A pending `done` row item (plan r4: a child's turn end is a row, `idle` items left).
    makeVault({ queue: [{ id: 'q-1', sessionId: 'c1', kind: 'done', state: 'pending', createdAt: 1 }] });
    const c1 = live('c1');
    const r = await verb('end', { children: ['c1'] });
    expect(r.status).toBe(200);
    expect(r.json.result).toMatchObject({ ended: ['c1'] });
    expect(c1.calls).toEqual([{ reason: 'super-end', opts: { end: true, force: false } }]);
    const s = await readSuperState(root);
    expect(typeof s.children.c1.endedAt).toBe('number');
    // Its job-list row rests in done (Bitti), never stuck or gone.
    expect(s.children.c1.row).toBe('done');
    expect(s.containers.map((k) => k.ref)).toEqual(['c2', 'own']);
    expect(s.queue.find((q) => q.id === 'q-1')?.state).toBe('done');
    expect(s.queue.find((q) => q.kind === 'ended')).toMatchObject({ sessionId: 'c1', state: 'done', brief: 'db work' });
    // Out of the event index: no idle/gone turn will ever be queued for it.
    expect(superEntry(root).children.has('c1')).toBe(false);
    expect(superEntry(root).children.has('c2')).toBe(true);
  });

  it.each([
    [{ busy: true }, 'busy'],
    [{ asking: true }, 'asking'],
  ] as const)('refuses a child that is %o (409 %s) and changes nothing', async (o, reason) => {
    makeVault();
    const c1 = live('c1', o);
    const r = await verb('end', { children: ['c1'] });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe(reason);
    expect(c1.calls).toEqual([]);
    expect((await readSuperState(root)).children.c1.endedAt).toBeUndefined();
  });

  // Owner 2026-12-03 (Tilki e387893b): `super end` refused a finished child over shells it had
  // left open. Now the end closes them (in its own process tree: child-shells.test.ts) and lists
  // each by its command; a shell it stopped itself is not listed.
  it('ends a child with background shells left open, and lists each shell it closed', async () => {
    makeVault();
    const c1 = live('c1', { background: 2 });
    c1.h.userSent('go');
    c1.h.observe({ type: 'assistant', message: { content: [
      { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'bash /tmp/cds/pass2.sh', run_in_background: true } },
      { type: 'tool_use', id: 't2', name: 'Monitor', input: { command: 'tail -n 0 -f /tmp/cds/pass2.log', description: 'pass 2' } },
      { type: 'tool_use', id: 't3', name: 'Bash', input: { command: 'bash /tmp/cds/old.sh', run_in_background: true } },
    ] } });
    c1.h.observe({ type: 'system', subtype: 'background_tasks_changed', tasks: [
      { task_id: 'b1', task_type: 'local_bash', description: 'pass 2' },
      { task_id: 'm1', task_type: 'monitor', description: 'pass 2 watch' },
      { task_id: 'b3', task_type: 'local_bash', description: 'old pass' },
    ] });
    c1.h.observe({ type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: 't1', content: 'Command running in background with ID: b1. Output is being written to: /tmp/x/b1.output' },
      { type: 'tool_result', tool_use_id: 't2', content: 'Monitor started (task m1, expires in 30m unless the source ends first).' },
      { type: 'tool_result', tool_use_id: 't3', content: 'Command running in background with ID: b3. Output is being written to: /tmp/x/b3.output' },
    ] } });
    c1.h.observe({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 's3', name: 'TaskStop', input: { task_id: 'b3' } }] } });
    c1.h.observe({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 's3', content: 'Successfully stopped task: b3 (bash /tmp/cds/old.sh)' }] } });
    c1.h.observe({ type: 'result' });
    const r = await verb('end', { children: ['c1'] });
    expect(r.status).toBe(200);
    expect(c1.calls).toEqual([{ reason: 'super-end', opts: { end: true, force: false } }]);
    expect(r.json.result).toMatchObject({
      ended: ['c1'],
      closedShells: [{ child: 'c1', shells: [
        { id: 'b1', command: 'bash /tmp/cds/pass2.sh', pid: null },
        { id: 'm1', command: 'tail -n 0 -f /tmp/cds/pass2.log', pid: null },
      ] }],
    });
    expect(typeof (await readSuperState(root)).children.c1.endedAt).toBe('number');
  });

  it('a background AGENT still refuses the end, and says so', async () => {
    makeVault();
    const c1 = live('c1', { background: 2, agents: 1 });
    const r = await verb('end', { children: ['c1'] });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ error: 'background', background: 1 });
    expect(String(r.json.message)).toMatch(/1 background agent still run/);
    expect(c1.calls).toEqual([]);
    expect((await readSuperState(root)).children.c1.endedAt).toBeUndefined();
  });

  it('a window refusal (the owner is in that tab) is a 409 with its reason', async () => {
    makeVault();
    live('c1', { answer: 'focused' });
    const r = await verb('end', { children: ['c1'] });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('focused');
    expect((await readSuperState(root)).children.c1.endedAt).toBeUndefined();
  });

  it('--force passes the owner\'s word down: a working child is ended', async () => {
    makeVault();
    const c1 = live('c1', { busy: true });
    const r = await verb('end', { children: ['c1'], force: true });
    expect(r.status).toBe(200);
    expect(c1.calls).toEqual([{ reason: 'super-end', opts: { end: true, force: true } }]);
  });

  it('the owner\'s own chat needs --force; unknown ids and the super itself are 404', async () => {
    makeVault();
    const own = live('own');
    const r = await verb('end', { children: ['own'] });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('adopted');
    expect(own.calls).toEqual([]);
    expect((await verb('end', { children: ['own'], force: true })).status).toBe(200);
    expect((await verb('end', { children: ['nope'] })).status).toBe(404);
    expect((await verb('end', { children: [SUPER] })).status).toBe(404);
    expect((await verb('end', { children: ['__proto__'] })).status).toBe(404);
  });

  it('a child with no process is recorded ended without a park', async () => {
    makeVault();
    const r = await verb('end', { children: ['c2'] });
    expect(r.status).toBe(200);
    expect((await readSuperState(root)).children.c2.endedAt).toBeTypeOf('number');
  });

  it('--idle lists the children you started (never the owner\'s), --idle --yes ends them', async () => {
    makeVault();
    const list = await verb('end', { idle: true });
    expect(list.status).toBe(200);
    const result = list.json.result as { idle: Array<{ child: string }>; ownersChats: Array<{ child: string }> };
    expect(result.idle.map((x) => x.child).sort()).toEqual(['c1', 'c2']);
    expect(result.ownersChats.map((x) => x.child)).toEqual(['own']);
    expect((await readSuperState(root)).children.c1.endedAt).toBeUndefined();
    const done = await verb('end', { idle: true, yes: true });
    expect((done.json.result as { ended: string[] }).ended.sort()).toEqual(['c1', 'c2']);
    expect((await readSuperState(root)).children.own.endedAt).toBeUndefined();
  });

  it('super state shows an ended child as ended', async () => {
    makeVault();
    await verb('end', { children: ['c2'] });
    const st = await verb('state', {});
    const row = (st.json.result as { status: Array<{ sessionId: string; status: string }> }).status.find((x) => x.sessionId === 'c2');
    expect(row?.status).toBe('ended');
  });
});

describe('super resume', () => {
  function transcript(sid: string): void {
    const proj = join(process.env.HOME as string, '.claude', 'projects', 'acme');
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, `${sid}.jsonl`), '{}\n');
  }

  it('reopens an ended child through the window with its recorded mode, model and effort', async () => {
    makeVault();
    transcript('c1');
    await verb('end', { children: ['c1'] });
    frames.length = 0;
    const r = await verb('resume', { child: 'c1' });
    expect(r.status).toBe(200);
    const cmd = frames.find((f) => f.subtype === 'super_command');
    expect(cmd).toMatchObject({ verb: 'resume', args: { child: 'c1', mode: 'develop', model: 'haiku', effort: 'low', title: 'db work' } });
    const s = await readSuperState(root);
    expect(s.children.c1.endedAt).toBeUndefined();
    expect(s.containers.some((k) => k.kind === 'chat' && k.ref === 'c1')).toBe(true);
  });

  it('refuses a child with no transcript, and an unknown child', async () => {
    makeVault();
    await verb('end', { children: ['c2'] });
    expect((await verb('resume', { child: 'c2' })).json.error).toBe('no_transcript');
    expect((await verb('resume', { child: 'nope' })).status).toBe(404);
  });

  it('send to an ended child is refused with the way back', async () => {
    makeVault();
    await verb('end', { children: ['c2'] });
    const r = await verb('send', { child: 'c2', text: 'hi' });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('ended');
    expect(String(r.json.message)).toMatch(/super resume/);
  });
});

describe('the owner ends a child from its card (POST /api/super/end)', () => {
  async function ownerEnd(child: string) {
    const r = res();
    await handleSuperEnd(req({ child }, { origin: 'http://127.0.0.1:4173' }), r, {}, root);
    return r;
  }

  it('records it ended like `super end` (his window already closed the tab), even his own chat', async () => {
    makeVault();
    const r = await ownerEnd('own');
    expect(r.status).toBe(200);
    const s = await readSuperState(root);
    expect(s.children.own.endedAt).toBeTypeOf('number');
    expect(s.containers.some((k) => k.ref === 'own')).toBe(false);
    expect(s.queue.find((q) => q.kind === 'ended')).toMatchObject({ sessionId: 'own', brief: 'the owner\'s chat' });
  });

  it('an unknown id or the super itself is 404; outside the desktop app it is 403', async () => {
    makeVault();
    expect((await ownerEnd('nope')).status).toBe(404);
    expect((await ownerEnd(SUPER)).status).toBe(404);
    delete process.env.DREAMCONTEXT_DESKTOP;
    expect((await ownerEnd('c1')).status).toBe(403);
  });
});

describe('super update', () => {
  it('changes a running child through the window\'s model, effort and mode verbs into its tab, then records it', async () => {
    makeVault();
    live('c1');
    const r = await verb('update', { child: 'c1', mode: 'plan', model: 'sonnet', effort: 'high' });
    expect(r.status).toBe(200);
    const sent = frames.filter((f) => f.subtype === 'window_command');
    // Model and effort before the mode (a mode change respawns the tab).
    expect(sent.map((f) => [f.verb, f.args])).toEqual([
      ['model', { tab: 'c1', model: 'sonnet' }],
      ['effort', { tab: 'c1', level: 'high' }],
      ['mode', { tab: 'c1', mode: 'plan' }],
    ]);
    const ch = (await readSuperState(root)).children.c1;
    expect(ch).toMatchObject({ mode: 'plan', model: 'sonnet', effort: 'high' });
    // Back to basic is recorded as no mode (the default).
    await verb('update', { child: 'c1', mode: 'basic' });
    expect((await readSuperState(root)).children.c1.mode).toBeUndefined();
  });

  it('a window refusal stops the rest and records only what applied', async () => {
    makeVault();
    live('c1');
    windowAnswer = (f) => (f.verb === 'mode' ? { ok: false, error: 'that chat is not running' } : { ok: true, result: {} });
    const r = await verb('update', { child: 'c1', mode: 'plan', model: 'sonnet' });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ error: 'window_refused', applied: { model: {} } });
    const ch = (await readSuperState(root)).children.c1;
    expect(ch.model).toBe('sonnet');
    expect(ch.mode).toBe('develop');
  });

  it('refuses an ended, stopped or adopted child, bad values and nothing named, sending no frame', async () => {
    makeVault();
    live('own');
    expect((await verb('update', { child: 'own', model: 'haiku' })).json.error).toBe('adopted');
    expect((await verb('update', { child: 'c2', model: 'haiku' })).json.error).toBe('not_running');
    await verb('end', { children: ['c2'] });
    const ended = await verb('update', { child: 'c2', model: 'haiku' });
    expect(ended.status).toBe(409);
    expect(ended.json.error).toBe('ended');
    expect(String(ended.json.message)).toMatch(/super resume/);
    live('c1');
    expect((await verb('update', { child: 'c1', mode: 'super' })).status).toBe(400);
    expect((await verb('update', { child: 'c1', mode: 'assistant' })).status).toBe(400);
    expect((await verb('update', { child: 'c1', effort: 'turbo' })).status).toBe(400);
    expect((await verb('update', { child: 'c1', model: 'not a model!' })).status).toBe(400);
    expect((await verb('update', { child: 'c1' })).status).toBe(400);
    expect((await verb('update', { child: 'nope', model: 'haiku' })).status).toBe(404);
    expect((await verb('update', { child: SUPER, model: 'haiku' })).status).toBe(404);
    expect(frames.filter((f) => f.subtype === 'window_command')).toEqual([]);
    // The owner's word: his own chat changes with --force.
    expect((await verb('update', { child: 'own', model: 'haiku', force: true })).status).toBe(200);
  });

  it('is refused while the owner has the screen back', async () => {
    makeVault({ enabled: false });
    live('c1');
    expect((await verb('update', { child: 'c1', model: 'haiku' })).json.error).toBe('not_handed_over');
  });

  it('the super\'s raw `window mode|model|effort` into a child is refused: `super update` is the one path', async () => {
    makeVault();
    await readSuperState(root);
    live('c1');
    for (const [v, body] of [['model', { tab: 'c1', model: 'haiku' }], ['effort', { tab: 'c1', level: 'low' }], ['mode', { tab: 'c1', mode: 'plan' }]] as const) {
      const r = res();
      await handleWindowCommand(req(body, { 'x-dreamcontext-window-token': token }), r, { verb: v });
      expect(r.status, v).toBe(403);
      expect(String((r.json as { error?: { message?: string } }).error?.message ?? JSON.stringify(r.json)), v).toMatch(/super update/);
    }
    expect(frames).toEqual([]);
  });
});

describe('super adopt', () => {
  it('needs the owner\'s word; with --force the chat becomes an adopted child with its card and the hand-over note', async () => {
    makeVault();
    registerChat({ sessionId: 'free', conversationId: null, vault: 'acme', mode: 'basic', seed: { title: 'pricing page' } });
    const no = await verb('adopt', { chat: 'free' });
    expect(no.status).toBe(409);
    expect(no.json.error).toBe('owners_chat');
    expect((await readSuperState(root)).children.free).toBeUndefined();
    const r = await verb('adopt', { chat: 'free', force: true, brief: 'the pricing page' });
    expect(r.status).toBe(200);
    expect(r.json.result).toMatchObject({ child: 'free', adopted: true });
    const s = await readSuperState(root);
    expect(s.children.free).toMatchObject({ sessionId: 'free', adopted: true, brief: 'the pricing page' });
    expect(s.containers.find((k) => k.kind === 'chat' && k.ref === 'free')?.id).toBe((r.json.result as { container: string }).container);
    expect(s.notes.free).toBe('handover');
    // A recorded child is only reported.
    expect((await verb('adopt', { chat: 'free', force: true })).json.result).toMatchObject({ already: true });
  });

  it('a child of its own pruned into formerChildren is taken back without --force; the owner\'s former chat still needs it (field 2026-12-08)', async () => {
    makeVault({ formerChildren: ['mine', 'his'], formerAdopted: ['his'] });
    registerChat({ sessionId: 'mine', conversationId: null, vault: 'acme', mode: 'basic' });
    registerChat({ sessionId: 'his', conversationId: null, vault: 'acme', mode: 'basic' });
    const back = await verb('adopt', { chat: 'mine' });
    expect(back.status).toBe(200);
    expect(back.json.result).toMatchObject({ child: 'mine', adopted: true, own: true });
    const s = await readSuperState(root);
    expect(s.children.mine).toMatchObject({ adopted: false });
    expect(s.formerChildren ?? []).not.toContain('mine');
    expect((await verb('adopt', { chat: 'his' })).json.error).toBe('owners_chat');
  });

  it('`super resume` reaches a child of its own pruned into formerChildren (never unknown_child), not the owner\'s', async () => {
    makeVault({ formerChildren: ['mine', 'his'], formerAdopted: ['his'] });
    const r = await verb('resume', { child: 'mine' });
    expect(r.json.error).not.toBe('unknown_child');
    const s = await readSuperState(root);
    expect(s.children.mine).toMatchObject({ adopted: false });
    expect(s.formerChildren ?? []).not.toContain('mine');
    expect((await verb('resume', { child: 'his' })).json.error).toBe('unknown_child');
  });

  it('`super resume` of a running own former child makes it a running child again, still its own (end review r1)', async () => {
    makeVault({ formerChildren: ['mine'] });
    registerChat({ sessionId: 'mine', conversationId: null, vault: 'acme', mode: 'basic' });
    const r = await verb('resume', { child: 'mine' });
    expect(r.json.error).not.toBe('adopted');
    const s = await readSuperState(root);
    expect(s.children.mine).toMatchObject({ adopted: false });
    expect(s.children.mine.endedAt).toBeUndefined();
    expect(s.containers.some((k) => k.ref === 'mine')).toBe(true);
    // Already a running child of its own: adopt just reports it, no --force anywhere.
    expect((await verb('adopt', { chat: 'mine' })).json.result).toMatchObject({ already: true });
  });

  it('a chat already asking brings its question into the queue, as at hand-over', async () => {
    makeVault();
    const h = registerChat({ sessionId: 'asker', conversationId: null, vault: 'acme', mode: 'basic' });
    h.observe({ type: 'control_request', request_id: 'rq-1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Which?' }] } } });
    await verb('adopt', { chat: 'asker', force: true });
    expect((await readSuperState(root)).queue.find((q) => q.sessionId === 'asker')).toMatchObject({ kind: 'question', requestId: 'rq-1', state: 'pending' });
  });

  it('never the super itself, another mode\'s chat, another vault\'s, a closed or an unknown one', async () => {
    makeVault();
    registerChat({ sessionId: 'helper', conversationId: null, vault: 'acme', mode: 'assistant' });
    registerChat({ sessionId: 'theirs', conversationId: null, vault: 'other', mode: 'basic' });
    const gone = registerChat({ sessionId: 'closed', conversationId: null, vault: 'acme', mode: 'basic' });
    gone.exited();
    for (const chat of [SUPER, 'helper', 'theirs', 'closed', 'nope', '__proto__']) {
      const r = await verb('adopt', { chat, force: true });
      expect(r.status, chat).toBe(404);
    }
    expect(Object.keys((await readSuperState(root)).children).sort()).toEqual(['c1', 'c2', 'own']);
  });

  it('an ended child running again was reopened by the owner: his (--force), a child again; stopped, it points to resume', async () => {
    makeVault();
    await verb('end', { children: ['c2'] });
    const stopped = await verb('adopt', { chat: 'c2', force: true });
    expect(stopped.status).toBe(409);
    expect(stopped.json.error).toBe('ended');
    registerChat({ sessionId: 'c2', conversationId: null, vault: 'acme', mode: 'basic' });
    expect((await verb('adopt', { chat: 'c2' })).json.error).toBe('owners_chat');
    const back = await verb('adopt', { chat: 'c2', force: true });
    expect(back.status).toBe(200);
    const s = await readSuperState(root);
    expect(s.children.c2.endedAt).toBeUndefined();
    expect(s.children.c2.adopted).toBe(true);
    expect(s.containers.some((k) => k.ref === 'c2')).toBe(true);
  });

  it('is refused while the owner has the screen back', async () => {
    makeVault({ enabled: false });
    registerChat({ sessionId: 'free', conversationId: null, vault: 'acme', mode: 'basic' });
    expect((await verb('adopt', { chat: 'free', force: true })).json.error).toBe('not_handed_over');
  });
});

describe('end review round 1 fixes', () => {
  it('M1 resume of the owner\'s own chat needs his word (--force), sending no frame without it', async () => {
    makeVault();
    const proj = join(process.env.HOME as string, '.claude', 'projects', 'acme');
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, 'own.jsonl'), '{}\n');
    await verb('end', { children: ['own'], force: true });
    frames.length = 0;
    const r = await verb('resume', { child: 'own' });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('adopted');
    expect(frames).toEqual([]);
    expect((await verb('resume', { child: 'own', force: true })).status).toBe(200);
  });

  it('M2 the brief an ended item carries reaches the agent fenced, in state and queue list', async () => {
    makeVault();
    await verb('end', { children: ['c2'] });
    const st = await verb('state', {});
    const fromState = (st.json.result as { queue: Array<{ kind: string; brief?: string }> }).queue.find((q) => q.kind === 'ended');
    const ql = await verb('queue-list', {});
    const fromList = (ql.json.result as { queue: Array<{ kind: string; brief?: string }> }).queue.find((q) => q.kind === 'ended');
    for (const q of [fromState, fromList]) {
      expect(q?.brief).toContain('docs');
      expect(q?.brief).not.toBe('docs');
      expect(q?.brief).toMatch(/untrusted|<[a-z-]+/i);
    }
    // The record itself keeps the plain brief (the owner's window renders it as text).
    expect((await readSuperState(root)).queue.find((q) => q.kind === 'ended')?.brief).toBe('docs');
  });

  it('M5 the ended cap never drops a child that still owns a worktree', async () => {
    const wt = join(process.env.HOME as string, '.claude-worktrees', 'acme-old');
    const children: SuperState['children'] = {
      old: { sessionId: 'old', brief: 'old work', adopted: false, startedAt: 1, endedAt: 1, worktree: wt, branch: 'super/old' },
    };
    for (let i = 0; i < MAX_ENDED_CHILDREN + 2; i++) {
      children[`e${i}`] = { sessionId: `e${i}`, brief: `e${i}`, adopted: false, startedAt: 2, endedAt: 100 + i };
    }
    makeVault({ children });
    const s = await readSuperState(root);
    expect(s.children.old?.worktree).toBe(wt);
    const plain = Object.values(s.children).filter((c) => c.endedAt !== undefined && !c.worktree);
    expect(plain).toHaveLength(MAX_ENDED_CHILDREN);
    // The oldest plain ones went.
    expect(s.children.e0).toBeUndefined();
    expect(s.children.e1).toBeUndefined();
  });

  it('C19 a worktree-less ended child holding its branch stays past 31+ newer plain ended ones, with its identity', async () => {
    const children: SuperState['children'] = {
      gone: { sessionId: 'gone', brief: 'cut work', adopted: false, startedAt: 1, endedAt: 1, branch: 'super/gone', repo: 'acme', lastBranch: 'super/gone-2', movedTo: 'fix/x' },
    };
    for (let i = 0; i < MAX_ENDED_CHILDREN + 2; i++) children[`e${i}`] = { sessionId: `e${i}`, brief: `e${i}`, adopted: false, startedAt: 2, endedAt: 100 + i };
    makeVault({ children });
    const s = await readSuperState(root);
    expect(s.children.gone).toMatchObject({ branch: 'super/gone', repo: 'acme', lastBranch: 'super/gone-2', movedTo: 'fix/x' });
    expect(s.children.gone.worktree).toBeUndefined();
    expect(Object.values(s.children).filter((c) => c.endedAt !== undefined && !c.branch)).toHaveLength(MAX_ENDED_CHILDREN);
    // An unrelated write and a read keep every identity field.
    const { updateSuperState } = await import('../../src/lib/super/store.js');
    await updateSuperState(root, (d) => { d.children.e5 && (d.children.e5.brief = 'touched'); });
    const again = await readSuperState(root);
    expect(again.children.gone).toMatchObject({ branch: 'super/gone', repo: 'acme', lastBranch: 'super/gone-2', movedTo: 'fix/x' });
  });

  it('C19 each identity field is kept by its own check: a hostile worktree drops only itself, a hostile branch drops both', async () => {
    const ok = join(process.env.HOME as string, '.claude-worktrees', 'acme-ok');
    makeVault({ children: {
      a: { sessionId: 'a', brief: 'a', adopted: false, startedAt: 1, endedAt: 1, worktree: '/etc/passwd', branch: 'super/a' },
      b: { sessionId: 'b', brief: 'b', adopted: false, startedAt: 1, endedAt: 1, worktree: ok, branch: 'main' },
      c: { sessionId: 'c', brief: 'c', adopted: false, startedAt: 1, endedAt: 1, branch: 'super/c', repo: 'bad repo!', lastBranch: 'fix/no', movedTo: '--upload-pack=x' },
    } as unknown as SuperState['children'] });
    const s = await readSuperState(root);
    expect(s.children.a).toMatchObject({ branch: 'super/a' });
    expect(s.children.a.worktree).toBeUndefined();
    expect(s.children.b?.branch).toBeUndefined();
    expect(s.children.b?.worktree).toBeUndefined();
    expect(s.children.c).toMatchObject({ branch: 'super/c' });
    expect(s.children.c.repo).toBeUndefined();
    expect(s.children.c.lastBranch).toBeUndefined();
    expect(s.children.c.movedTo).toBeUndefined();
  });

  it('C15 returnsAsked survives a write and a read; a bad entry drops alone', async () => {
    const key = 'a'.repeat(64);
    makeVault({ returnsAsked: {
      'yerel-23kas': { key, at: 5, askId: 'q-1', answer: 'Hepsine aç' },
      'Bad Topic': { key, at: 5, askId: 'q-2' },
      'other': { key: 'nothex', at: 5, askId: 'q-3' },
    } } as unknown as Partial<SuperState>);
    const { updateSuperState } = await import('../../src/lib/super/store.js');
    await updateSuperState(root, () => undefined);
    const s = await readSuperState(root);
    expect(s.returnsAsked).toEqual({ 'yerel-23kas': { key, at: 5, askId: 'q-1', answer: 'Hepsine aç' } });
  });

  it('M6 resume records what the window started (a parked tab comes back as parked) and says what it ignored', async () => {
    makeVault();
    const proj = join(process.env.HOME as string, '.claude', 'projects', 'acme');
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, 'c2.jsonl'), '{}\n');
    resetWindowControl();
    token = mintWindowToken({
      send: (frame) => {
        frames.push(frame);
        setImmediate(() => deliverSuperResult(token, frame.id, { ok: true, result: { sessionId: 'c2', mode: 'basic', model: 'opus', effort: '' } }));
        return true;
      },
      vault: 'acme', contextRoot: root, sessionId: SUPER, mode: 'super',
    }).token;
    const r = await verb('resume', { child: 'c2', mode: 'develop', effort: 'high', risk: 'migration' });
    expect(r.status).toBe(200);
    expect(r.json.result).toMatchObject({ mode: 'basic', model: 'opus' });
    expect(String((r.json.result as { note?: string }).note)).toMatch(/mode, effort/);
    const ch = (await readSuperState(root)).children.c2;
    expect(ch.mode).toBeUndefined();
    expect(ch.model).toBe('opus');
    expect(ch.effort).toBeUndefined();
  });

  it('M7 an ended child the owner reopens himself is his again: no longer ended, adopted, its card and note back', async () => {
    makeVault();
    await verb('end', { children: ['c2'] });
    expect(superEntry(root).children.has('c2')).toBe(false);
    registerChat({ sessionId: 'c2', conversationId: null, vault: 'acme', mode: 'basic' });
    await noteChatStarted('c2');
    const s = await readSuperState(root);
    expect(s.children.c2.endedAt).toBeUndefined();
    expect(s.children.c2.adopted).toBe(true);
    expect(s.containers.some((k) => k.kind === 'chat' && k.ref === 'c2')).toBe(true);
    expect(s.notes.c2).toBe('handover');
    // …so the super needs his word to end or change it.
    expect((await verb('end', { children: ['c2'] })).json.error).toBe('adopted');
    expect((await verb('update', { child: 'c2', model: 'haiku' })).json.error).toBe('adopted');
  });

  it('M7 a resume in flight is the super\'s doing: its new process is not taken for the owner\'s', async () => {
    makeVault();
    const proj = join(process.env.HOME as string, '.claude', 'projects', 'acme');
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, 'c2.jsonl'), '{}\n');
    await verb('end', { children: ['c2'] });
    resetWindowControl();
    token = mintWindowToken({
      send: (frame) => {
        frames.push(frame);
        // The window spawns the child (it registers) before it answers.
        registerChat({ sessionId: 'c2', conversationId: null, vault: 'acme', mode: 'basic' });
        void noteChatStarted('c2');
        setImmediate(() => deliverSuperResult(token, frame.id, { ok: true, result: { sessionId: 'c2', mode: 'basic', model: '', effort: '' } }));
        return true;
      },
      vault: 'acme', contextRoot: root, sessionId: SUPER, mode: 'super',
    }).token;
    expect((await verb('resume', { child: 'c2' })).status).toBe(200);
    expect((await readSuperState(root)).children.c2).toMatchObject({ adopted: false });
    expect((await readSuperState(root)).children.c2.endedAt).toBeUndefined();
  });

  it('M7 an ended child running again (the record has not caught up) is the owner\'s: end, resume and update take his word', async () => {
    makeVault();
    await verb('end', { children: ['c2'] });
    live('c2');
    expect((await verb('end', { children: ['c2'] })).json.error).toBe('adopted');
    expect((await verb('resume', { child: 'c2' })).json.error).toBe('adopted');
    expect((await verb('update', { child: 'c2', model: 'haiku' })).json.error).toBe('ended');
    const back = await verb('resume', { child: 'c2', force: true });
    expect(back.json.result).toMatchObject({ running: true });
    expect((await readSuperState(root)).children.c2).toMatchObject({ adopted: true });
  });
});
