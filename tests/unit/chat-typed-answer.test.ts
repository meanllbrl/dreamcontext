/**
 * Owner 2026-12-09 ("Bu normal chat'teki agent icin de gecerli"): in a normal chat, what he TYPES
 * in the Composer while an AskUserQuestion card waits is that card's answer; the card closes,
 * never a stuck card plus a queued message. Only his own typed words (the Composer's armed mark):
 * a `super send`, a run report, a receipt or a re-sent row still waits behind the card (review r1).
 * Harness: chat-answer-offline.test.ts's fake socket.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

class FakeWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static all: FakeWebSocket[] = [];
  readonly OPEN = 1;
  readyState = 0;
  url: string;
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  throwOnSend = false;
  closed = 0;
  constructor(url: string) { this.url = url; FakeWebSocket.all.push(this); }
  send(d: string) { if (this.throwOnSend) throw new Error('gone'); this.sent.push(d); }
  close() { this.closed += 1; this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  drop(code: number) { this.readyState = 3; this.onclose?.({ code }); }
  frame(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
}

const QUESTIONS = [{ question: 'Which db?', options: [{ label: 'postgres' }, { label: 'sqlite' }] }];
const ask = (requestId: string) => ({
  type: 'control_request', request_id: requestId,
  request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', requires_user_interaction: true, input: { questions: QUESTIONS } },
});
const reattached = (busy: boolean) => ({ type: '_meta', subtype: 'reattached', busy });
const result = { type: 'result', subtype: 'success', is_error: false, result: 'done', num_turns: 1 };
const CID = '6f1c2e9a-a001-4a5b-8c9d-0123456789ab';

beforeEach(async () => {
  vi.useFakeTimers();
  FakeWebSocket.all = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('location', { protocol: 'https:', host: 'quiet-lake-1234.trycloudflare.com', assign: vi.fn() });
  vi.stubGlobal('document', {
    createElement: () => ({ className: '', remove() {}, style: {}, appendChild() {} }),
    addEventListener() {}, removeEventListener() {}, visibilityState: 'visible', querySelector: () => null,
  });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ messages: [], items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });
  const { clearSurveyDraftsForTests } = await import('../../dashboard/src/components/sleepy/chat/surveyDrafts');
  clearSurveyDraftsForTests();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open() {
  const { createChatSession } = await import('../../dashboard/src/components/sleepy/chatSession');
  return createChatSession('demo', false, () => {}, CID, false, '', '', '', '', false, 'basic', '', '', null, '');
}
const last = () => FakeWebSocket.all[FakeWebSocket.all.length - 1];
const answers = (ws: FakeWebSocket) => ws.sent.map((d) => JSON.parse(d)).filter((f) => f.type === 'answer');
const pendingIds = (s: Awaited<ReturnType<typeof open>>) => s.getModel().pending.map((p) => `${p.kind}:${p.requestId}`).map((k) => k.replace(/^question:/, ''));


import { armTypedSend, disarmTypedSend } from '../../dashboard/src/components/sleepy/chat/composerScratch';

const userFrames = (ws: FakeWebSocket) => ws.sent.map((d) => JSON.parse(d)).filter((f) => f.type === 'user');

describe('his typed words answer the waiting card', () => {
  it('typed in the Composer (steer while the card waits): the card\'s answer, the card closes, nothing queued', async () => {
    const s = await open();
    last().open();
    last().frame(ask('req-1'));
    // The message carries a quote block too; the card gets only his own words.
    const message = '> earlier line\n\nsqlite, it is a small app';
    armTypedSend(message, 'sqlite, it is a small app');
    try { expect(s.steer(message)).toBe(true); } finally { disarmTypedSend(); }
    expect(answers(last())).toEqual([expect.objectContaining({ requestId: 'req-1', behavior: 'allow', updatedInput: expect.objectContaining({ answers: { 'Which db?': 'sqlite, it is a small app' } }) })]);
    expect(userFrames(last())).toEqual([]);
    expect(pendingIds(s)).toEqual([]);
    expect(s.getModel().queued).toEqual([]);
    s.dispose();
  });

  it('text he did not type now (a super send, a run report, a re-sent row) never answers it: it waits behind the card', async () => {
    const s = await open();
    last().open();
    last().frame(ask('req-1'));
    s.enqueue('stop and wait', { steerWhenPossible: true });
    expect(s.steer('[run report] done')).toBe(false);
    armTypedSend('postgres', 'postgres');
    try { s.enqueue('postgres', { resubmit: true }); } finally { disarmTypedSend(); }
    expect(answers(last())).toEqual([]);
    expect(pendingIds(s)).toEqual(['req-1']);
    expect(s.getModel().queued.map((q) => q.text)).toEqual(['stop and wait', 'postgres']);
    s.dispose();
  });
});
