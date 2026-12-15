/**
 * The Super Agent's OWN permission on the phone (owner 2026-12-13, from his iPhone: the chat list
 * said "Waiting on you · Bash" while the Super chat showed only "Thinking"; the Super waited 90
 * minutes on its own Bash). Its prompt is a `control_request` the phone mirror never carries and
 * main's record holds no item for it, so only a Mac window ever drew it. Now the phone's question
 * read lists it, and Allow / Deny reach the Super with or without a window. A child's permission,
 * drawn in the same Super chat, says whose it is.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { deliverHubResult, mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';
import { resetSuperIndex, SUPER_STATE_REL } from '../../src/lib/super/store.js';
import { emptySuperState, type SuperQueueItem } from '../../src/lib/super/types.js';
import { _resetChatRegistry, registerChat, registerRequestAnswerer } from '../../src/lib/assistant/chat-registry.js';
import type { OpenRequest, RequestResponse } from '../../src/lib/super/request-answer.js';
import { _resetSuperInbox } from '../../src/lib/super/inbox.js';
import { handleSuperPhonePermission, handleSuperPhoneQuestions, ownPhonePermissions, OWN_PERMISSION_PREFIX } from '../../src/server/routes/super-phone-questions.js';
import { markPhoneSocket } from '../../src/server/phone-origin.js';
import { DEVICE_COOKIE, macHandsfreeAuth } from '../../src/server/handsfree-auth.js';
import { phoneQuestionItems, type PhoneSuperQuestionsWire } from '../../dashboard/src/components/sleepy/super/usePhoneSuperQuestions.js';

let dir: string;
let vault: string;
const savedEnv = { HOME: process.env.HOME, DESKTOP: process.env.DREAMCONTEXT_DESKTOP };
const SUPER = 'sess-a';
const CHILD = 'child-a';
const OWN_ID = `${OWN_PERMISSION_PREFIX}perm-own`;

function makeVault(state: Record<string, unknown>): string {
  const root = join(dir, 'acme', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), ...state }));
  return root;
}
function req(o: { body?: unknown; phone?: boolean; method?: string } = {}): IncomingMessage {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  const socket = { remoteAddress: '127.0.0.1' };
  if (o.phone) markPhoneSocket(socket);
  const headers: Record<string, string> = { host: '127.0.0.1:4173' };
  if (o.phone) headers.cookie = `${DEVICE_COOKIE}=${macHandsfreeAuth().store.createDevice()}`;
  Object.assign(r, { headers, socket, method: o.method ?? 'POST', url: '/' });
  setImmediate(() => { (r as unknown as PassThrough).end(o.body === undefined ? '' : JSON.stringify(o.body)); });
  return r;
}
function res(): ServerResponse & { status: number; json: Record<string, unknown> } {
  const out = { status: 0, json: {} as Record<string, unknown> } as ServerResponse & { status: number; json: Record<string, unknown> };
  (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
  (out as unknown as { setHeader: () => void }).setHeader = () => undefined;
  (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
  return out;
}
/** The Super's own chat, waiting on its own Bash (a can_use_tool prompt, as in the field). */
function superAsks(command = 'sed -n 1,50p ~/.dreamcontext/x.txt', requestId = 'perm-own') {
  const h = registerChat({ sessionId: SUPER, conversationId: SUPER, vault: 'acme', mode: 'super' });
  h.userSent('go');
  h.observe({ type: 'control_request', request_id: requestId, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command }, description: 'Read Super state brief', tool_use_id: 'tu-own' } });
  return h;
}
/** The Super's own process: answers what it still holds open (no window in between). */
function superProcess(open: Record<string, OpenRequest>) {
  const written: Array<{ requestId: string } & RequestResponse> = [];
  const off = registerRequestAnswerer(SUPER, (requestId, respond) => {
    const r = open[requestId] ? respond(open[requestId]) : null;
    if (!r) return false;
    written.push({ requestId, ...r });
    return true;
  });
  return { written, off };
}
async function phoneList(phone = true): Promise<PhoneSuperQuestionsWire> {
  const r = res();
  await handleSuperPhoneQuestions(req({ phone, method: 'GET' }), r, {}, vault);
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json as unknown as PhoneSuperQuestionsWire;
}
async function phoneDecide(choice: 'allow' | 'deny', item = OWN_ID, requestId = 'perm-own') {
  const r = res();
  await handleSuperPhonePermission(req({ phone: true, body: { item, requestId, choice } }), r, {}, vault);
  return r;
}

beforeEach(() => {
  resetWindowControl();
  resetSuperIndex();
  _resetChatRegistry();
  _resetSuperInbox();
  dir = mkdtempSync(join(tmpdir(), 'phone-own-perm-'));
  process.env.HOME = join(dir, 'home');
  mkdirSync(process.env.HOME, { recursive: true });
  process.env.DREAMCONTEXT_DESKTOP = '1';
  vault = makeVault({ session: SUPER, enabled: true, children: {}, queue: [] });
});
afterEach(() => {
  process.env.HOME = savedEnv.HOME;
  if (savedEnv.DESKTOP === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = savedEnv.DESKTOP;
  rmSync(dir, { recursive: true, force: true });
});

describe('the Super\'s own permission is on the phone the moment it waits', () => {
  it('the phone\'s read lists it as a permission card with its command and words', async () => {
    superAsks();
    const wire = await phoneList();
    expect(wire.session).toBe(SUPER);
    const own = wire.questions.find((q) => q.id === OWN_ID);
    expect(own, JSON.stringify(wire)).toBeTruthy();
    expect(own).toMatchObject({ kind: 'permission', sessionId: SUPER, requestId: 'perm-own', permission: { tool: 'Bash', text: 'sed -n 1,50p ~/.dreamcontext/x.txt', description: 'Read Super state brief' } });
    expect(own!.permission!.who).toBeUndefined();
    // The phone's hook turns it into an open item the Super chat draws (RemotePermission).
    const { open, permissions } = phoneQuestionItems(wire);
    expect(open.map((q) => q.id)).toEqual([OWN_ID]);
    expect(permissions.get(OWN_ID)?.tool).toBe('Bash');
  });

  it('keeps one place: the same request read twice has the same time', async () => {
    superAsks();
    const a = (await phoneList()).questions[0].createdAt;
    await new Promise((r) => setTimeout(r, 5));
    const b = (await phoneList()).questions[0].createdAt;
    expect(b).toBe(a);
  });

  it('never on the laptop\'s read: its own window already draws it', async () => {
    superAsks();
    expect((await phoneList(false)).questions).toEqual([]);
  });

  it('a plan approval is not a permission card; an answered request leaves', () => {
    const e = { pendingQuestion: { requestId: 'p', toolName: 'ExitPlanMode', isPermission: true, text: '', options: [] }, earlierPending: [] };
    expect(ownPhonePermissions(SUPER, e)).toEqual([]);
    expect(ownPhonePermissions(SUPER, { pendingQuestion: null })).toEqual([]);
    const held = { pendingQuestion: { requestId: 'r', toolName: 'Bash', isPermission: true, text: 'ls', options: [] } };
    expect(ownPhonePermissions(SUPER, held, new Set(['r']))).toEqual([]);
  });

  it('a Super of ANOTHER project is never listed here', async () => {
    const h = registerChat({ sessionId: SUPER, conversationId: SUPER, vault: 'beta', mode: 'super' });
    h.userSent('go');
    h.observe({ type: 'control_request', request_id: 'perm-own', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 'tu' } });
    expect((await phoneList()).questions).toEqual([]);
  });
});

describe('Allow / Deny on the Super\'s own permission, with NO Mac window', () => {
  it('Allow goes into the Super\'s own process, the call echoed as the window does', async () => {
    superAsks();
    const p = superProcess({ 'perm-own': { toolName: 'Bash', input: { command: 'ls' } } });
    const r = await phoneDecide('allow');
    p.off();
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(p.written).toEqual([{ requestId: 'perm-own', behavior: 'allow', updatedInput: { command: 'ls' } }]);
  });

  it('Deny goes in with the window\'s own words', async () => {
    superAsks();
    const p = superProcess({ 'perm-own': { toolName: 'Bash', input: { command: 'ls' } } });
    const r = await phoneDecide('deny');
    p.off();
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(p.written).toEqual([{ requestId: 'perm-own', behavior: 'deny', message: 'Denied by user.' }]);
  });

  it('no window and no process to take it: 409 no_window, nothing written (the card offers a retry)', async () => {
    superAsks();
    const r = await phoneDecide('allow');
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('no_window');
  });

  it('a request no longer pending is stale, never a blind write', async () => {
    superAsks();
    const p = superProcess({ 'perm-own': { toolName: 'Bash', input: { command: 'ls' } } });
    const r = await phoneDecide('allow', `${OWN_PERMISSION_PREFIX}gone`, 'gone');
    p.off();
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('stale_request');
    expect(p.written).toEqual([]);
  });
});

describe('with a Mac window open, its own window answers first (the Mac flow is unchanged)', () => {
  it('the phone\'s Allow travels as the window\'s answer_pending; the server writes nothing', async () => {
    superAsks();
    const p = superProcess({ 'perm-own': { toolName: 'Bash', input: { command: 'ls' } } });
    const frames: Array<{ subtype: string; verb: string; args: Record<string, unknown> }> = [];
    const t = mintWindowToken({
      send: (f: unknown) => {
        const frame = f as { subtype: string; id: string; verb: string; args: Record<string, unknown> };
        frames.push(frame);
        setImmediate(() => deliverHubResult(t, frame.id, { ok: true }));
        return true;
      },
      vault: 'acme', contextRoot: vault, sessionId: SUPER, mode: 'super',
    }).token;
    const r = await phoneDecide('allow');
    p.off();
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(frames.map((f) => [f.subtype, f.verb, f.args.kind, f.args.choice])).toEqual([['hub_command', 'answer_pending', 'permission', 'allow_once']]);
    expect(p.written).toEqual([]);
  });
});

describe('a child\'s permission in the Super chat says whose it is', () => {
  it('named by its job card, as the phone\'s agenda names it', async () => {
    const item: SuperQueueItem = { id: 'q-perm1', sessionId: CHILD, kind: 'permission', requestId: 'perm-1', state: 'pending', createdAt: 1 };
    vault = makeVault({
      session: SUPER, enabled: true, queue: [item],
      children: { [CHILD]: { sessionId: CHILD, brief: 'Chat scroll fix', adopted: false, startedAt: 1 } },
    });
    const h = registerChat({ sessionId: CHILD, conversationId: CHILD, vault: 'acme', mode: 'basic' });
    h.userSent('go');
    h.observe({ type: 'control_request', request_id: 'perm-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'dreamcontext builder review packet x' }, description: 'Write round 2 packets for the fix', tool_use_id: 'tu-1' } });
    const wire = await phoneList();
    const q = wire.questions.find((x) => x.id === 'q-perm1');
    expect(q?.permission?.who).toBe('Chat scroll fix');
    expect(phoneQuestionItems(wire).permissions.get('q-perm1')?.who).toBe('Chat scroll fix');
  });
});

describe('a Super\'s own permission item in its record (a member Super\'s, K1) takes the own path', () => {
  it('answerChildPermission hands it to the Super\'s own process, never the child verbs', async () => {
    const { answerChildPermission } = await import('../../src/lib/super/answer.js');
    vault = makeVault({ session: SUPER, enabled: true, children: {}, queue: [{ id: 'q-own', sessionId: SUPER, kind: 'permission', own: true, requestId: 'perm-own', state: 'escalated', createdAt: 1 }] });
    superAsks();
    const p = superProcess({ 'perm-own': { toolName: 'Bash', input: { command: 'ls' } } });
    const r = await answerChildPermission(vault, 'main', { item: 'q-own', requestId: 'perm-own', choice: 'allow' });
    p.off();
    expect(r).toEqual({ ok: true });
    expect(p.written).toEqual([{ requestId: 'perm-own', behavior: 'allow', updatedInput: { command: 'ls' } }]);
  });

  it('listed once, by its item, never again as own:<id>', async () => {
    vault = makeVault({ session: SUPER, enabled: true, children: {}, queue: [{ id: 'q-own', sessionId: SUPER, kind: 'permission', own: true, requestId: 'perm-own', state: 'escalated', createdAt: 1 }] });
    superAsks();
    const ids = (await phoneList()).questions.map((q) => q.id);
    expect(ids).toEqual(['q-own']);
  });
});

describe('once answered, the card leaves the phone\'s read', () => {
  it('the chat relays the answer (answered) and the CLI ends the call: no longer listed', async () => {
    const h = registerChat({ sessionId: SUPER, conversationId: SUPER, vault: 'acme', mode: 'super' });
    h.userSent('go');
    h.observe({ type: 'system', subtype: 'init', session_id: 'c1', permissionMode: 'auto' });
    h.observe({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu-own', name: 'Bash', input: { command: 'ls' } }] } });
    h.observe({ type: 'control_request', request_id: 'perm-own', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 'tu-own', requires_user_interaction: true } });
    expect((await phoneList()).questions.map((q) => q.id)).toEqual([OWN_ID]);
    h.answered('perm-own');
    expect((await phoneList()).questions).toEqual([]);
    h.observe({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-own', content: [{ type: 'text', text: 'ok' }] }] } });
    h.observe({ type: 'result', subtype: 'success', is_error: false, result: 'read it', session_id: 'c1' });
    expect((await phoneList()).questions).toEqual([]);
  });
});
