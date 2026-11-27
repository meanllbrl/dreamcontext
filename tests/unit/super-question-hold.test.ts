/**
 * Task bekleyen-sonra C13: a question he put in Later holds nothing. While the Super's ask A is in
 * Later a child's question goes through `nextBatch`, a new `super ask` B is accepted, nothing is
 * "still open" in his face, and the same card as A is answered `repeated` with the put-off note.
 * Synthetic project "acme"; every word fictional.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-question-hold-home-`);
});

// The child c1 still asks its question r-1 (the registry's view), so it is never "moved on".
vi.mock('../../src/lib/assistant/chat-registry.js', async (orig) => {
  const real = await orig<typeof import('../../src/lib/assistant/chat-registry.js')>();
  const asking = { sessionId: 'c1', status: 'asking', pendingQuestion: { requestId: 'r-1', text: 'Acme: which port?', isPermission: false } };
  return { ...real, getChat: (id: string) => (id === 'c1' ? asking : real.getChat(id)) };
});

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { _resetChatRegistry } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { emptySuperState, type SuperQueueItem, type SuperState } from '../../src/lib/super/types.js';
import { _resetSuperInbox, nextBatch, noteHeld, ownerHead, ownerQuestionOpen } from '../../src/lib/super/inbox.js';
import { _resetOwnerQuestions, setOwnerQuestionSinks } from '../../src/lib/super/owner-question.js';
import { handleSuperVerb } from '../../src/server/routes/super.js';
import { mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';
import { resetLaterTick, setLater } from '../../src/lib/super/later.js';

const SUPER = 'super-0002-bbbb';
const HOUR = 60 * 60 * 1000;
let dir: string;
let root: string;
let token = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'super-question-hold-'));
  root = join(dir, 'acme', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  _resetChatRegistry();
  resetSuperIndex();
  _resetSuperInbox();
  resetWindowControl();
  resetLaterTick();
  _resetOwnerQuestions();
  setOwnerQuestionSinks({ presence: () => ({ vault: null, session: null }), banner: () => true, push: () => 0 });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({
    ...emptySuperState(), session: SUPER, enabled: true,
    children: { c1: { sessionId: 'c1', brief: '', adopted: true, startedAt: 1 } },
  }));
  token = mintWindowToken({ send: () => true, vault: 'acme', contextRoot: root, sessionId: SUPER, mode: 'super' }).token;
});
afterEach(() => { resetLaterTick(); rmSync(dir, { recursive: true, force: true }); _resetOwnerQuestions(); });

function req(body: unknown): IncomingMessage {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(r, { headers: { host: '127.0.0.1:4173', 'x-dreamcontext-window-token': token }, socket: { remoteAddress: '127.0.0.1' }, method: 'POST', url: '/' });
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
  await handleSuperVerb(req(body), r, { verb: name });
  return r;
}
const result = (r: { json: Record<string, unknown> }) => (r.json.result ?? r.json) as Record<string, unknown>;
const card = (title: string, q = 'Which colour should the pay button be?') => ({
  title, questions: [{ question: q, header: 'Colour', options: [{ label: 'Blue' }, { label: 'Green' }] }],
});
const openAsks = async () => (await readSuperState(root)).queue.filter((q) => q.kind === 'ask' && q.state !== 'done');

describe('C13: a postponed question holds nothing', () => {
  it('pure: a child question passes nextBatch and noteHeld holds nothing while the ask is in Later', () => {
    const now = Date.now();
    const a: SuperQueueItem = { id: 'qa', sessionId: SUPER, kind: 'ask', state: 'escalated', createdAt: 1 };
    const child: SuperQueueItem = { id: 'qc', sessionId: 'c1', kind: 'question', state: 'pending', createdAt: 2, requestId: 'r-1' };
    const st: SuperState = { ...emptySuperState(), session: SUPER, enabled: true, children: { c1: { sessionId: 'c1', brief: '', adopted: true, startedAt: 1 } }, queue: [a, child] };
    // Held: neither delivered nor even looked at (it waits behind his open question).
    const seen = (b: { items: SuperQueueItem[]; drop: string[] }) => [...b.items.map((q) => q.id), ...b.drop];
    expect(seen(nextBatch(st, undefined, now))).toEqual([]);
    const later: SuperState = { ...st, later: [{ key: 'q:qa', until: now + HOUR, at: now }] };
    expect(ownerQuestionOpen(later, now)).toBe(false);
    // Put off: the gate lets it through to the Super.
    expect(nextBatch(later, undefined, now).items.map((q) => q.id)).toEqual(['qc']);
    expect(noteHeld({ ...later, queue: later.queue.map((q) => ({ ...q })) })).toBe(false);
    // Back at its time: it holds again and is the head again.
    expect(seen(nextBatch(later, undefined, now + HOUR))).toEqual([]);
    expect(ownerHead(later, now + HOUR)?.id).toBe('qa');
  });

  it('through the verb: B is accepted while A is in Later; the same card as A answers repeated with the put-off note', async () => {
    const first = await verb('ask', { ask: card('Acme checkout → button colour') });
    expect(first.status).toBe(200);
    const a = result(first).item as string;
    // While A is open, a different card is refused.
    const refused = await verb('ask', { ask: card('Acme pricing → plan names', 'Which plan names?') });
    expect(refused.status).not.toBe(200);
    await setLater(root, `q:${a}`, Date.now() + HOUR);
    const b = await verb('ask', { ask: card('Acme pricing → plan names', 'Which plan names?') });
    expect(b.status).toBe(200);
    expect(result(b).repeated).toBeUndefined();
    const bId = result(b).item as string;
    expect(bId).not.toBe(a);
    expect((await openAsks()).map((q) => q.id).sort()).toEqual([a, bId].sort());
    // A again: not a second card, the put-off one with the note.
    const again = await verb('ask', { ask: card('Acme checkout → button colour') });
    expect(again.status).toBe(200);
    expect(result(again)).toMatchObject({ item: a, repeated: true });
    expect(String(result(again).note)).toMatch(/put this question off until \d\d:\d\d/);
    expect(String(result(again).note)).toMatch(/Do not ask it again/);
    expect((await openAsks())).toHaveLength(2);
    // The head is B now; A heads again once its time comes (oldest first).
    const s = await readSuperState(root);
    expect(ownerHead(s)?.id).toBe(bId);
    expect(ownerHead(s, Date.now() + 2 * HOUR)?.id).toBe(a);
  });
});

describe('C11: a postponed row reaches Telegram only when it returns, once', () => {
  it('skipped while in Later, offered once after its time, a sent one never again', async () => {
    const { offerOwnerItemsToTelegram, noteTelegramSend } = await import('../../src/lib/super/owner-question.js');
    const sent: string[] = [];
    setOwnerQuestionSinks({ telegram: ({ item }) => { sent.push(item.id); return true; } });
    const now = Date.now();
    const a: SuperQueueItem = { id: 'qa', sessionId: SUPER, kind: 'ask', state: 'escalated', createdAt: 1, ownerText: 'Acme: ship today?' };
    const st = { enabled: true, session: SUPER, queue: [a], later: [{ key: 'q:qa', until: now + HOUR, at: now }] };
    offerOwnerItemsToTelegram('acme', st);
    expect(sent).toEqual([]);
    // Its time came (the tick removed the entry): offered as new, once.
    const back = { ...st, later: undefined };
    offerOwnerItemsToTelegram('acme', back);
    expect(sent).toEqual(['qa']);
    noteTelegramSend('qa', { ok: true });
    offerOwnerItemsToTelegram('acme', back);
    expect(sent).toEqual(['qa']);
  });
});
