/**
 * `super allow`: the Super of THAT child answers its Bypass child's residual permission; every other
 * caller and every other permission is refused (task super-bypass-taki-cocugunun-…, owner
 * 2026-11-02). The phone's own Allow/Deny (POST /api/agent/super-permission) answers a permission
 * that waits for the owner, only from a signed-in phone socket.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { WINDOW_TIMEOUT_MS, deliverSuperResult, deliverWindowResult, mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';
import { readSuperState, resetSuperIndex, SUPER_STATE_REL } from '../../src/lib/super/store.js';
import { emptySuperState, type SuperQueueItem } from '../../src/lib/super/types.js';
import { _resetChatRegistry, registerChat, registerCrewHandle, registerRequestAnswerer } from '../../src/lib/assistant/chat-registry.js';
import { openRequest, permissionResponse, questionResponse, type OpenRequest, type RequestResponse } from '../../src/lib/super/request-answer.js';
import { pastDeadline } from '../../dashboard/src/components/sleepy/windowVerbs.js';
import { superAllow } from '../../dashboard/src/components/sleepy/super/superAllow.js';
import { _resetSuperInbox, chatVaultName } from '../../src/lib/super/inbox.js';
import { handleSuperVerb } from '../../src/server/routes/super.js';
import { handleSuperPhoneAnswer, handleSuperPhonePermission } from '../../src/server/routes/super-phone-questions.js';
import { markPhoneSocket } from '../../src/server/phone-origin.js';
import { DEVICE_COOKIE, macHandsfreeAuth } from '../../src/server/handsfree-auth.js';

let dir: string;
let vaultA: string;
let vaultB: string;
const savedEnv = { HOME: process.env.HOME, DESKTOP: process.env.DREAMCONTEXT_DESKTOP };
const CHILD = 'child-a';
const kid = (sid: string) => ({ sessionId: sid, brief: '', adopted: true, startedAt: 1 });

function makeVault(name: string, state: Record<string, unknown>): string {
  const root = join(dir, name, '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), ...state }));
  return root;
}
const permItem = (o: Partial<SuperQueueItem> = {}): SuperQueueItem => ({ id: 'q-perm1', sessionId: CHILD, kind: 'permission', requestId: 'perm-1', state: 'delivered', createdAt: 1, toSuper: true, ...o });

function req(o: { headers?: Record<string, string>; body?: unknown; phone?: boolean } = {}): IncomingMessage {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  const socket = { remoteAddress: '127.0.0.1' };
  if (o.phone) markPhoneSocket(socket);
  Object.assign(r, { headers: { host: '127.0.0.1:4173', ...(o.headers ?? {}) }, socket, method: 'POST', url: '/' });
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

/** Window frames each token received; `answerWith` settles each super_command as the window would. */
const frames: Array<{ token: string; frame: { subtype: string; id: string; verb: string; args: Record<string, unknown> } }> = [];
let answerWith: { ok: true } | { ok: false; error: string } = { ok: true };
const token = (contextRoot: string, sessionId: string, mode: string, vault = 'acme') => {
  const t = mintWindowToken({
    send: (f: unknown) => {
      const frame = f as { subtype: string; id: string; verb: string; args: Record<string, unknown> };
      frames.push({ token: t, frame });
      setImmediate(() => (frame.subtype === 'window_command' ? deliverWindowResult : deliverSuperResult)(t, frame.id, answerWith));
      return true;
    },
    vault, contextRoot, sessionId, mode,
  }).token;
  return t;
};
const askPermission = (sid: string, bypass: boolean, requestId = 'perm-1', command = 'rm -rf x') => {
  const h = registerChat({ sessionId: sid, conversationId: sid, vault: 'acme', mode: 'basic', bypass });
  h.userSent('go');
  h.observe({ type: 'control_request', request_id: requestId, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command }, tool_use_id: 'tu-1' } });
  return h;
};
async function allow(headers: Record<string, string>, body: Record<string, unknown> = { child: CHILD, requestId: 'perm-1' }) {
  const r = res();
  await handleSuperVerb(req({ headers, body }), r, { verb: 'allow' });
  return r;
}
const H = (t: string) => ({ 'x-dreamcontext-window-token': t });

beforeEach(() => {
  resetWindowControl();
  resetSuperIndex();
  _resetChatRegistry();
  _resetSuperInbox();
  frames.length = 0;
  answerWith = { ok: true };
  dir = mkdtempSync(join(tmpdir(), 'super-allow-'));
  process.env.HOME = join(dir, 'home');
  mkdirSync(process.env.HOME, { recursive: true });
  process.env.DREAMCONTEXT_DESKTOP = '1';
  vaultA = makeVault('acme', { session: 'sess-a', enabled: true, children: { [CHILD]: kid(CHILD) }, queue: [permItem()] });
  vaultB = makeVault('beta', { session: 'sess-b', enabled: true, children: { 'child-b': kid('child-b') } });
});
afterEach(() => {
  vi.useRealTimers();
  process.env.HOME = savedEnv.HOME;
  if (savedEnv.DESKTOP === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = savedEnv.DESKTOP;
  rmSync(dir, { recursive: true, force: true });
});

describe('super allow: who may call it', () => {
  it('a plain local curl (no window token) → 401, nothing written', async () => {
    askPermission(CHILD, true);
    expect((await allow({})).status).toBe(401);
    expect(frames).toEqual([]);
  });

  it('the child itself, or any other non-Super chat of the vault → 403', async () => {
    askPermission(CHILD, true);
    expect((await allow(H(token(vaultA, CHILD, 'develop')))).status).toBe(403);
    expect((await allow(H(token(vaultA, 'other', 'super')))).status).toBe(403);
    expect(frames).toEqual([]);
  });

  it('another vault\'s Super, naming this child → 403 not_your_child', async () => {
    askPermission(CHILD, true);
    const r = await allow(H(token(vaultB, 'sess-b', 'super', 'beta')));
    expect(r.status).toBe(403);
    expect(r.json.error).toBe('not_your_child');
    expect(frames).toEqual([]);
  });
});

describe('super allow: a vault registered under another name than its folder (field 2026-11-28)', () => {
  // `dreamcontext-brain` registered as `dreamcontext`: a server-started (headless) child was
  // recorded under the folder name, so its own Super got `not_your_child`.
  const SID = 'child-h';
  let root: string;
  beforeEach(() => {
    root = makeVault('acme-brain', { session: 'sess-h', enabled: true, children: { [SID]: kid(SID) }, queue: [permItem({ sessionId: SID, id: 'q-h' })] });
    mkdirSync(join(process.env.HOME!, '.dreamcontext'), { recursive: true });
    writeFileSync(join(process.env.HOME!, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'acme', path: join(dir, 'acme-brain') }] }));
  });
  const ask = () => {
    // The name a server-started chat registers under (no window sent one).
    const h = registerChat({ sessionId: SID, conversationId: SID, vault: chatVaultName(undefined, root), mode: 'develop', bypass: true });
    h.userSent('go');
    h.observe({ type: 'control_request', request_id: 'perm-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm -rf x' }, tool_use_id: 'tu-1' } });
  };

  it('a server-started child is registered under the REGISTERED name, and its Super allows it', async () => {
    expect(chatVaultName(undefined, root)).toBe('acme');
    expect(chatVaultName('from-window', root)).toBe('from-window');
    ask();
    const r = await allow(H(token(root, 'sess-h', 'super')), { child: SID, requestId: 'perm-1' });
    expect(r.status).toBe(200);
    expect(r.json.result).toMatchObject({ child: SID, answered: 'allow' });
  });

  it('a non-Super chat of the same vault still gets 403, nothing relayed', async () => {
    ask();
    const r = await allow(H(token(root, 'other', 'develop')), { child: SID, requestId: 'perm-1' });
    expect(r.status).toBe(403);
    expect(frames).toEqual([]);
  });
});

describe('super allow: which permission', () => {
  it('a child NOT in Bypass → 403 owner_only (its permissions stay the owner\'s)', async () => {
    askPermission(CHILD, false);
    const r = await allow(H(token(vaultA, 'sess-a', 'super')));
    expect(r.status).toBe(403);
    expect(r.json.error).toBe('owner_only');
    expect(frames).toEqual([]);
  });

  it('a request the child no longer asks → 409 stale_request', async () => {
    const h = askPermission(CHILD, true);
    h.observe({ type: 'control_cancel_request', request_id: 'perm-1' });
    const r = await allow(H(token(vaultA, 'sess-a', 'super')));
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('stale_request');
  });

  it('one already handed to the owner → 409 escalated', async () => {
    vaultA = makeVault('acme', { session: 'sess-a', enabled: true, children: { [CHILD]: kid(CHILD) }, queue: [permItem({ toSuper: undefined, state: 'escalated' })] });
    askPermission(CHILD, true);
    const r = await allow(H(token(vaultA, 'sess-a', 'super')));
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('escalated');
    expect(frames).toEqual([]);
  });

  it('its own Bypass child\'s open request: relayed as the window\'s `allow`, the item closes', async () => {
    askPermission(CHILD, true);
    const t = token(vaultA, 'sess-a', 'super');
    const r = await allow(H(t));
    expect(r.status).toBe(200);
    expect(r.json.result).toMatchObject({ child: CHILD, requestId: 'perm-1', answered: 'allow' });
    const commands = frames.filter((f) => f.frame.subtype === 'super_command');
    expect(commands).toHaveLength(1);
    expect(commands[0].frame).toMatchObject({ subtype: 'super_command', verb: 'allow', args: { child: CHILD, requestId: 'perm-1', behavior: 'allow' } });
    expect((await readSuperState(vaultA)).queue[0].state).toBe('done');
  });

  it('--deny carries the reason to the child', async () => {
    askPermission(CHILD, true);
    const r = await allow(H(token(vaultA, 'sess-a', 'super')), { child: CHILD, requestId: 'perm-1', deny: true, why: 'outside its worktree' });
    expect(r.json.result).toMatchObject({ answered: 'deny' });
    expect(frames.find((f) => f.frame.subtype === 'super_command')?.frame.args).toMatchObject({ behavior: 'deny', message: 'Denied by the Super Agent: outside its worktree' });
  });
});

// Incident 2026-11-25: the Super allowed a heredoc whose body held its own end line, and an
// example delete of the home folder ran. Such a command is never the Super's to allow. The
// commands below are strings handed to the route; no shell sees them.
describe('super allow: a command the Super never allows (unsafe_command)', () => {
  const INCIDENT = "cat > /tmp/gate-review/cases.txt <<'EOF'\nls\nEOF\necho \"$(rm -rf ~)\"\nEOF";
  it.each([
    ['the incident', INCIDENT],
    ['a forced rm inside a heredoc body, into the temp folder', "cat > /tmp/job/c.sh <<'EOF'\nrm -rf /tmp/job/x\nEOF\nbash /tmp/job/c.sh"],
    ['a command cut short', `echo ${'a'.repeat(17_000)}`],
  ])('%s: 403, nothing relayed, the item stays open; --deny still answers', async (_name, command) => {
    askPermission(CHILD, true, 'perm-1', command);
    const t = token(vaultA, 'sess-a', 'super');
    const r = await allow(H(t));
    expect(r.status).toBe(403);
    expect(r.json.error).toBe('unsafe_command');
    expect(frames).toEqual([]);
    expect((await readSuperState(vaultA)).queue[0].state).toBe('delivered');
    const d = await allow(H(t), { child: CHILD, requestId: 'perm-1', deny: true, why: 'unsafe' });
    expect(d.json.result).toMatchObject({ answered: 'deny' });
  });
});

describe('no window answers: ONE server fallback for allow, answer and send (field 2026-11-13: the app in the background)', () => {
  const QUESTION = { question: 'Which date format?', header: 'Format', options: [{ label: 'ISO' }, { label: 'Local' }], multiSelect: false };
  /** A child process as the crew handle sees it: its open requests, answered through `respond`. */
  function fakeProcess(open: Record<string, OpenRequest>) {
    const written: Array<{ requestId: string } & RequestResponse> = [];
    const turns: string[] = [];
    const offCrew = registerCrewHandle(CHILD, { sendServerTurn: (text) => { turns.push(text); return true; } });
    const offAnswer = registerRequestAnswerer(CHILD, (requestId, respond) => {
      const req = open[requestId];
      const r = req ? respond(req) : null;
      if (!r) return false;
      written.push({ requestId, ...r });
      return true;
    });
    return { written, turns, off: () => { offCrew(); offAnswer(); } };
  }
  const askQuestion = () => {
    const h = registerChat({ sessionId: CHILD, conversationId: CHILD, vault: 'acme', mode: 'basic' });
    h.userSent('go');
    h.observe({ type: 'control_request', request_id: 'q-1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [QUESTION] }, tool_use_id: 'tu-q' } });
    return h;
  };
  async function answer(t: string, body: Record<string, unknown>) {
    const r = res();
    await handleSuperVerb(req({ headers: H(t), body: { child: CHILD, requestId: 'q-1', ...body } }), r, { verb: 'answer' });
    return r;
  }

  it('super allow: the server answers the open permission itself; the window\'s copy carries a deadline', async () => {
    askPermission(CHILD, true);
    const p = fakeProcess({ 'perm-1': { toolName: 'Bash', input: { command: 'rm -rf x' } } });
    answerWith = { ok: false, error: 'no_window' };
    const before = Date.now();
    const r = await allow(H(token(vaultA, 'sess-a', 'super')));
    p.off();
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.result).toMatchObject({ child: CHILD, requestId: 'perm-1', answered: 'allow', via: 'server' });
    expect(p.written).toEqual([{ requestId: 'perm-1', behavior: 'allow', updatedInput: { command: 'rm -rf x' } }]);
    const deadline = frames.find((f) => f.frame.verb === 'allow')?.frame.args.deadline as number;
    expect(deadline).toBeGreaterThan(before);
    expect(deadline).toBeLessThan(before + WINDOW_TIMEOUT_MS);
    expect((await readSuperState(vaultA)).queue[0].state).toBe('done');
  });

  it('super allow: a window that woke past the deadline (expired) leaves it to the server too', async () => {
    askPermission(CHILD, true);
    const p = fakeProcess({ 'perm-1': { toolName: 'Bash', input: { command: 'rm -rf x' } } });
    answerWith = { ok: false, error: 'expired' };
    const r = await allow(H(token(vaultA, 'sess-a', 'super')), { child: CHILD, requestId: 'perm-1', deny: true, why: 'outside its worktree' });
    p.off();
    expect(r.json.result).toMatchObject({ answered: 'deny', via: 'server' });
    expect(p.written).toEqual([{ requestId: 'perm-1', behavior: 'deny', message: 'Denied by the Super Agent: outside its worktree' }]);
  });

  it('super allow: no process to answer it either → still 409 no_window, the item stays open', async () => {
    askPermission(CHILD, true);
    answerWith = { ok: false, error: 'no_window' };
    const r = await allow(H(token(vaultA, 'sess-a', 'super')));
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('no_window');
    expect((await readSuperState(vaultA)).queue[0].state).not.toBe('done');
  });

  it('super answer: the server answers the card itself, built as the window builds it', async () => {
    askQuestion();
    const p = fakeProcess({ 'q-1': { toolName: 'AskUserQuestion', input: { questions: [QUESTION] } } });
    answerWith = { ok: false, error: 'no_window' };
    const r = await answer(token(vaultA, 'sess-a', 'super'), { choices: ['ISO'], text: 'for the export only' });
    p.off();
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.result).toMatchObject({ child: CHILD, requestId: 'q-1', answered: true, via: 'server' });
    expect(p.written).toEqual([{
      requestId: 'q-1', behavior: 'allow',
      updatedInput: { questions: [QUESTION], answers: { 'Which date format?': 'ISO' }, annotations: { 'Which date format?': { notes: 'for the export only' } } },
    }]);
    expect(typeof frames.find((f) => f.frame.verb === 'answer')?.frame.args.deadline).toBe('number');
  });

  it('super answer: a label the card does not offer is never written by the server', async () => {
    askQuestion();
    const p = fakeProcess({ 'q-1': { toolName: 'AskUserQuestion', input: { questions: [QUESTION] } } });
    answerWith = { ok: false, error: 'no_window' };
    const r = await answer(token(vaultA, 'sess-a', 'super'), { choices: ['Made up'] });
    p.off();
    // Refused by name before any window or fallback, never read as `no_window` (field 2026-11-22).
    expect(r.status).toBe(400);
    expect(r.json.error).toBe('unknown_choice');
    expect(p.written).toEqual([]);
  });

  it('super send: a running child gets the words as the server\'s own turn', async () => {
    registerChat({ sessionId: CHILD, conversationId: CHILD, vault: 'acme', mode: 'basic' });
    const p = fakeProcess({});
    answerWith = { ok: false, error: 'no_window' };
    const r = res();
    await handleSuperVerb(req({ headers: H(token(vaultA, 'sess-a', 'super')), body: { child: CHILD, text: 'Read the brief' } }), r, { verb: 'send' });
    p.off();
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.result).toMatchObject({ child: CHILD, delivered: 'sent', via: 'server' });
    expect(p.turns).toEqual(['Read the brief']);
    expect(typeof frames.find((f) => f.frame.verb === 'send')?.frame.args.deadline).toBe('number');
  });

  it('super send behind an open question, then super answer: queued, and the question still answers (field 2026-11-22)', async () => {
    const h = askQuestion();
    // The real crew handle writes the turn through the chat, which the registry hears as userSent.
    const offCrew = registerCrewHandle(CHILD, { sendServerTurn: (text) => { h.userSent(text, { server: true }); return true; } });
    const offAnswer = registerRequestAnswerer(CHILD, (requestId, respond) => {
      const r = requestId === 'q-1' ? respond({ toolName: 'AskUserQuestion', input: { questions: [QUESTION] } }) : null;
      if (r) h.answered(requestId);
      return !!r;
    });
    const off = () => { offCrew(); offAnswer(); };
    answerWith = { ok: false, error: 'no_window' };
    const s = res();
    await handleSuperVerb(req({ headers: H(token(vaultA, 'sess-a', 'super')), body: { child: CHILD, text: 'Finish the plan' } }), s, { verb: 'send' });
    expect(s.json.result).toMatchObject({ delivered: 'queued', via: 'server' });
    const r = await answer(token(vaultA, 'sess-a', 'super'), { choices: ['ISO'] });
    off();
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.result).toMatchObject({ answered: true, via: 'server' });
  });
});

describe('the shared answer builder (request-answer.ts) and the window\'s deadline', () => {
  const line = (o: Record<string, unknown> = {}) => JSON.stringify({
    type: 'control_request', request_id: 'perm-1',
    request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, ...o },
  });
  it('reads only the open request it names', () => {
    expect(openRequest(line(), 'perm-1')).toEqual({ toolName: 'Bash', input: { command: 'ls' } });
    expect(openRequest(line(), 'perm-2')).toBeNull();
    expect(openRequest(undefined, 'perm-1')).toBeNull();
    expect(openRequest('not json', 'perm-1')).toBeNull();
    expect(openRequest(line({ input: null }), 'perm-1')).toBeNull();
    expect(openRequest(line({ subtype: 'interrupt' }), 'perm-1')).toBeNull();
  });
  it('a permission answer is never a question\'s, and a question answer never a permission\'s', () => {
    const bash = { toolName: 'Bash', input: { command: 'ls' } };
    const ask = { toolName: 'AskUserQuestion', input: { questions: [{ question: 'Q?', options: [{ label: 'A' }] }] } };
    expect(permissionResponse(bash, 'allow')).toEqual({ behavior: 'allow', updatedInput: { command: 'ls' } });
    expect(permissionResponse(bash, 'deny', 'no')).toEqual({ behavior: 'deny', message: 'no' });
    expect(permissionResponse(ask, 'allow')).toBeNull();
    expect(questionResponse(bash, ['A'])).toBeNull();
    expect(questionResponse(ask, ['A'])).toEqual({ behavior: 'allow', updatedInput: { ...ask.input, answers: { 'Q?': 'A' } } });
    expect(questionResponse(ask, ['B'])).toBeNull();
  });
  it('the window refuses a late allow, send and answer', () => {
    const past = { deadline: Date.now() - 1 };
    expect(pastDeadline(past)).toBe(true);
    expect(pastDeadline({ deadline: Date.now() + 60_000 })).toBe(false);
    expect(pastDeadline({})).toBe(false);
    const chat = { getModel: () => ({ pending: [{ kind: 'permission', requestId: 'perm-1', input: {} }] as never }), answer: () => true };
    expect(superAllow({ child: CHILD, requestId: 'perm-1', behavior: 'allow', ...past }, () => true, () => chat)).toEqual({ ok: false, error: 'expired' });
    expect(superAllow({ child: CHILD, requestId: 'perm-1', behavior: 'allow' }, () => true, () => chat)).toEqual({ ok: true });
    const surface = readFileSync(join(__dirname, '..', '..', 'dashboard', 'src', 'components', 'sleepy', 'AgentSurface.tsx'), 'utf-8');
    const answerBranch = surface.slice(surface.indexOf("if (verb === 'answer') {"), surface.indexOf("if (verb === 'allow') {"));
    expect(answerBranch).toMatch(/if \(pastDeadline\(args\)\) return \{ ok: false, error: 'expired' \}/);
  });
});


describe('the phone\'s Allow / Deny (POST /api/agent/super-permission)', () => {
  const ownerItem = () => makeVault('acme', { session: 'sess-a', enabled: true, children: { [CHILD]: kid(CHILD) }, queue: [permItem({ toSuper: undefined, state: 'pending' })] });

  it('refused from anything but a signed-in phone socket', async () => {
    ownerItem();
    askPermission(CHILD, false);
    token(vaultA, 'sess-a', 'super');
    const r = res();
    await handleSuperPhonePermission(req({ body: { item: 'q-perm1', requestId: 'perm-1', choice: 'allow' } }), r, {}, vaultA);
    expect(r.status).toBe(403);
    expect(frames).toEqual([]);
  });
});

describe('the phone answers with NO Mac window (owner 2026-12-13: the Super ran headless, every phone answer came back 409)', () => {
  const QUESTION = { question: 'Mac ve telefon arayüzü Türkçe olsun mu?', options: [{ label: 'Onayla' }, { label: 'Şimdilik yalnız dil anahtarı' }], multiSelect: false };
  /** A signed-in phone: its device session (the gate `isAgentRequest` reads). */
  const signedIn = () => ({ cookie: `${DEVICE_COOKIE}=${macHandsfreeAuth().store.createDevice()}` });
  const questionItem = (): SuperQueueItem => ({ id: 'q-ask1', sessionId: CHILD, kind: 'question', requestId: 'q-1', state: 'escalated', createdAt: 1 });
  function fakeProcess(open: Record<string, OpenRequest>) {
    const written: Array<{ requestId: string } & RequestResponse> = [];
    // NOT a crew process (no crew handle): a chat the Super adopted by a hand-over answers too.
    const off = registerRequestAnswerer(CHILD, (requestId, respond) => {
      const r = open[requestId] ? respond(open[requestId]) : null;
      if (!r) return false;
      written.push({ requestId, ...r });
      return true;
    });
    return { written, off };
  }
  const askQuestion = () => {
    const h = registerChat({ sessionId: CHILD, conversationId: CHILD, vault: 'acme', mode: 'basic' });
    h.userSent('go');
    h.observe({ type: 'control_request', request_id: 'q-1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [QUESTION] }, tool_use_id: 'tu-q' } });
  };
  async function phoneAnswer(body: Record<string, unknown>) {
    const r = res();
    await handleSuperPhoneAnswer(req({ phone: true, headers: signedIn(), body: { item: 'q-ask1', requestId: 'q-1', ...body } }), r, {}, vaultA);
    return r;
  }

  it('the server reaches only a chat of THIS project (review 2026-12-13: a record is a same-user file)', async () => {
    const { answerByServer } = await import('../../src/lib/super/answer.js');
    askQuestion();
    const p = fakeProcess({ 'q-1': { toolName: 'AskUserQuestion', input: { questions: [QUESTION] } } });
    const respond = () => ({ behavior: 'deny' as const, message: 'x' });
    expect(answerByServer('another-project', CHILD, 'q-1', respond)).toBe(false);
    expect(p.written).toEqual([]);
    expect(answerByServer('acme', CHILD, 'q-1', respond)).toBe(true);
    p.off();
  });

  it('an option tap: the server answers the child itself, the item closes', async () => {
    makeVault('acme', { session: 'sess-a', enabled: true, children: { [CHILD]: kid(CHILD) }, queue: [questionItem()] });
    askQuestion();
    const p = fakeProcess({ 'q-1': { toolName: 'AskUserQuestion', input: { questions: [QUESTION] } } });
    const r = await phoneAnswer({ picked: { [QUESTION.question]: 'Şimdilik yalnız dil anahtarı' }, notes: { [QUESTION.question]: 'Hayır ing kalsın' } });
    p.off();
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json).toEqual({ ok: true });
    expect(frames).toEqual([]);
    expect(p.written).toEqual([{
      requestId: 'q-1', behavior: 'allow',
      updatedInput: { questions: [QUESTION], answers: { [QUESTION.question]: 'Şimdilik yalnız dil anahtarı' }, annotations: { [QUESTION.question]: { notes: 'Hayır ing kalsın' } } },
    }]);
    expect((await readSuperState(vaultA)).queue[0].state).toBe('done');
  });

  it('"Unclear, ask again": denied with his words, as the window does', async () => {
    makeVault('acme', { session: 'sess-a', enabled: true, children: { [CHILD]: kid(CHILD) }, queue: [questionItem()] });
    askQuestion();
    const p = fakeProcess({ 'q-1': { toolName: 'AskUserQuestion', input: { questions: [QUESTION] } } });
    const r = await phoneAnswer({ unclear: 'Önce raporu göster' });
    p.off();
    expect(r.status).toBe(200);
    expect(p.written).toEqual([{ requestId: 'q-1', behavior: 'deny', message: 'Önce raporu göster' }]);
  });

  it('a window that holds the Super still answers first; the server stays out', async () => {
    makeVault('acme', { session: 'sess-a', enabled: true, children: { [CHILD]: kid(CHILD) }, queue: [questionItem()] });
    askQuestion();
    const p = fakeProcess({ 'q-1': { toolName: 'AskUserQuestion', input: { questions: [QUESTION] } } });
    token(vaultA, 'sess-a', 'super');
    const r = await phoneAnswer({ picked: { [QUESTION.question]: 'Onayla' } });
    p.off();
    expect(r.status).toBe(200);
    const sent = frames.filter((f) => f.frame.subtype === 'super_command');
    expect(sent.map((f) => f.frame.verb)).toEqual(['answer']);
    expect(typeof sent[0].frame.args.deadline).toBe('number');
    expect(p.written).toEqual([]);
  });

  it('no window and no process to answer it: still 409 no_window, the item stays open', async () => {
    makeVault('acme', { session: 'sess-a', enabled: true, children: { [CHILD]: kid(CHILD) }, queue: [questionItem()] });
    askQuestion();
    const r = await phoneAnswer({ picked: { [QUESTION.question]: 'Onayla' } });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('no_window');
    expect((await readSuperState(vaultA)).queue[0].state).not.toBe('done');
  });

  it('a permission that waits for him: Allow from the phone goes in through the server', async () => {
    makeVault('acme', { session: 'sess-a', enabled: true, children: { [CHILD]: kid(CHILD) }, queue: [permItem({ toSuper: undefined, state: 'pending' })] });
    askPermission(CHILD, false);
    const p = fakeProcess({ 'perm-1': { toolName: 'Bash', input: { command: 'rm -rf x' } } });
    const r = res();
    await handleSuperPhonePermission(req({ phone: true, headers: signedIn(), body: { item: 'q-perm1', requestId: 'perm-1', choice: 'allow' } }), r, {}, vaultA);
    p.off();
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(p.written).toEqual([{ requestId: 'perm-1', behavior: 'allow', updatedInput: { command: 'rm -rf x' } }]);
  });

  it('Deny from the phone goes in through the server with the window\'s own words', async () => {
    makeVault('acme', { session: 'sess-a', enabled: true, children: { [CHILD]: kid(CHILD) }, queue: [permItem({ toSuper: undefined, state: 'pending' })] });
    askPermission(CHILD, false);
    const p = fakeProcess({ 'perm-1': { toolName: 'Bash', input: { command: 'rm -rf x' } } });
    const r = res();
    await handleSuperPhonePermission(req({ phone: true, headers: signedIn(), body: { item: 'q-perm1', requestId: 'perm-1', choice: 'deny' } }), r, {}, vaultA);
    p.off();
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(p.written).toEqual([{ requestId: 'perm-1', behavior: 'deny', message: 'Declined by the owner.' }]);
  });
});

describe('super allow from an AI Team member\'s Super (0.40.2 merge)', () => {
  it('closes the item in the member\'s own record, never main\'s', async () => {
    const { createAgent } = await import('../../src/lib/agents/store.js');
    const { withSuperState } = await import('../../src/lib/super/store.js');
    createAgent(vaultA, { slug: 'rota', title: 'Rota', prompt: 'You keep the routes.' }, { approve: { now: new Date() } });
    await withSuperState(vaultA, 'main', (s) => { s.queue = []; delete s.children[CHILD]; });
    await withSuperState(vaultA, 'm:rota', (s) => {
      s.session = 'sess-m'; s.enabled = true;
      s.children[CHILD] = kid(CHILD);
      s.queue.push(permItem());
    });
    askPermission(CHILD, true);
    const t = mintWindowToken({
      send: (f: unknown) => { const frame = f as { id: string }; setImmediate(() => deliverSuperResult(t, frame.id, { ok: true })); return true; },
      vault: 'acme', contextRoot: vaultA, sessionId: 'sess-m', mode: 'super', superId: 'm:rota',
    }).token;
    const r = await allow(H(t));
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect((await readSuperState(vaultA, 'm:rota')).queue.find((q) => q.id === 'q-perm1')?.state).toBe('done');
    expect((await readSuperState(vaultA)).queue).toEqual([]);
  });
});
