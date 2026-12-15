/**
 * The Super hands a plan approval off instead of talking to the owner (owner 2026-11-13, a real
 * project: "planı bana özetlemiyor ekranda açmıyor, karar orada seni bekliyor"). Before: a Plan
 * child's question was `direct`, so it sat on his bar, oldest first, BEHIND another job's question
 * ("1 more waiting"), never as a card in the Super chat; the Super's event turn was told "it is
 * already in front of him, no text", so it wrote three sentences that pointed at a stage holding
 * only the child's chat ("the summary is open on the stage").
 *
 * Now a Plan child's question waits on the Super; only its `queue ask` puts it in front of him,
 * as a card in its own chat; without a report card that ask is refused.
 *
 * 2026-11-18 (owner: "aynı özet üç kez"): the summary stands on that report card only, so a text
 * that points at it is right and draws no warning (the text warning of 2026-11-13 is gone).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-plan-q-home-`);
});

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { _resetChatRegistry, assistantText, assistantThinking, getChat, isNarrationBlock, pendingRequestIds, registerChat, type ChatHandle } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import {
  _resetSuperInbox, _superInboxDrained, attachSuperInbox, ownerQuestionOpen, startSuperInbox, superQueueHead, superTurnEnded,
  type SuperEventFrame, type SuperInbox,
} from '../../src/lib/super/inbox.js';
import { _resetOwnerQuestions, setOwnerQuestionSinks } from '../../src/lib/super/owner-question.js';
import { handleSuperVerb } from '../../src/server/routes/super.js';
import { deliverSuperResult, mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';
import { queueHead } from '../../dashboard/src/components/sleepy/super/superHandover.js';
import { openOwnerQuestions } from '../../dashboard/src/components/sleepy/super/superQuestions.js';
import { BATCH_LAST_LINE, OWNER_VOICE, PLAN_QUESTION_LINE } from '../../src/lib/super/inbox.js';
import { FINDING_FIRST_REFUSAL, PLAN_REPORT_REFUSAL, findingFirstRefusal, planReportRefusal } from '../../src/lib/super/ask-summary.js';
import { superBriefing } from '../../src/server/chat-modes.js';

const SUPER = 'sup-plan-1';
const C1 = 'child-0001-aaaa';
const C2 = 'child-0002-bbbb';
const W = { timeout: 10_000 };
let dir: string;
let root: string;
let token = '';
let banners: Array<{ title: string; body: string; link: string | null }>;
const handles = new Map<string, ChatHandle>();

const reg = (sid: string, mode = 'basic'): ChatHandle => {
  const h = registerChat({ sessionId: sid, conversationId: null, vault: 'acme', mode });
  handles.set(sid, h);
  return h;
};
const askQuestion = (h: ChatHandle, requestId: string, question = 'Postgres or sqlite?') => h.observe({
  type: 'control_request', request_id: requestId,
  request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question, options: [{ label: 'postgres' }, { label: 'sqlite' }] }] } },
});

function fakeInbox(busy: { on: boolean }) {
  const delivered: Array<{ text: string; event: SuperEventFrame }> = [];
  const inbox: SuperInbox = {
    id: `inbox-${Math.random()}`, sessionId: SUPER, attached: () => true, idle: () => !busy.on,
    deliver: async (text, event) => { delivered.push({ text, event }); return true; },
  };
  return { inbox, delivered };
}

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
async function superAnswer(child: string, requestId: string) {
  const r = res();
  await handleSuperVerb(req({ child, requestId, choices: ['postgres'] }), r, { verb: 'answer' });
  return r;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'super-plan-q-'));
  root = join(dir, 'acme', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  _resetChatRegistry();
  resetSuperIndex();
  _resetSuperInbox();
  resetWindowControl();
  _resetOwnerQuestions();
  handles.clear();
  banners = [];
  setOwnerQuestionSinks({
    presence: () => ({ vault: null, session: null }),
    banner: (title, body, link) => { banners.push({ title, body, link }); return true; },
    push: () => 0,
  });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({
    ...emptySuperState(), session: SUPER, enabled: true,
    children: { [C1]: { sessionId: C1, brief: 'Plan the Pix twin', adopted: false, startedAt: 1, mode: 'plan' }, [C2]: { sessionId: C2, brief: 'Who buys the MX test', adopted: true, startedAt: 1 } },
    containers: [{ id: 'web-plan', kind: 'web', ref: '_dream_context/tmp/super/pix-plan.html', shape: 'square', place: 'float', title: 'Pix plan' }],
  }));
  // The window: a `super answer` it carries out answers the child through its own session.
  token = mintWindowToken({
    vault: 'acme', contextRoot: root, sessionId: SUPER, mode: 'super',
    send: (frame) => {
      if (frame.subtype === 'super_command' && frame.verb === 'answer') {
        const a = frame.args as { child: string; requestId: string };
        setImmediate(() => { handles.get(a.child)?.answered(a.requestId); deliverSuperResult(token, frame.id, { ok: true, result: {} }); });
      }
      return true;
    },
  }).token;
  const sup = reg(SUPER, 'super');
  sup.userSent('');
  sup.observe({ type: 'result' });
  await startSuperInbox([root]);
});
afterEach(async () => {
  await _superInboxDrained();
  _resetSuperInbox();
  _resetOwnerQuestions();
  rmSync(dir, { recursive: true, force: true });
});

const itemOf = async (requestId: string) => (await readSuperState(root)).queue.find((q) => q.requestId === requestId);
const planAsk = (h: ChatHandle, requestId: string) => h.observe({
  type: 'control_request', request_id: requestId,
  request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Start the plan?', description: 'Problem: no Pix twin.\n- a\n- b\n- c', options: [{ label: 'Start' }, { label: 'Not yet' }] }] } },
});
async function queueAsk(item: string, show?: string[]) {
  const r = res();
  await handleSuperVerb(req({ item, text: 'Start the Pix twin plan?', ...(show ? { show } : {}) }), r, { verb: 'queue-ask' });
  return r;
}
/** What the Super wrote, in the shape it wrote it: three sentences, no summary. */
const POINTER = 'The Pix twin plan is ready. The summary is open on the stage. A question card waits for your start.';
const out = (r: { json: Record<string, unknown> }) => (r.json.result ?? r.json) as Record<string, unknown>;
const superSays = (text: string) => handles.get(SUPER)!.observe({ type: 'assistant', message: { content: [{ type: 'text', text }] } } as never);

describe("a Plan child's question reaches the owner through the Super", { timeout: 30_000 }, () => {
  it('waits on the Super, never on his bar behind another job, and its event says so', async () => {
    const busy = { on: true };
    const { inbox, delivered } = fakeInbox(busy);
    attachSuperInbox(inbox);
    // Another job's question came first and holds the bar.
    askQuestion(reg(C2), 'req-mx');
    await vi.waitFor(async () => expect(await itemOf('req-mx')).toBeDefined(), W);
    planAsk(reg(C1, 'plan'), 'req-plan');
    await vi.waitFor(async () => expect(await itemOf('req-plan')).toBeDefined(), W);
    const item = (await itemOf('req-plan'))!;
    expect(item.direct).toBeUndefined();
    expect(item.state).toBe('pending');
    const s = await readSuperState(root);
    expect(superQueueHead(s)?.requestId).toBe('req-mx');
    expect(queueHead(s)?.requestId).toBe('req-mx');
    busy.on = false;
    superTurnEnded(SUPER);
    await vi.waitFor(() => expect(delivered.some((d) => d.text.includes(`item=${item.id}`))).toBe(true), W);
    const text = delivered.map((d) => d.text).join('\n');
    expect(text).toContain(PLAN_QUESTION_LINE);
    const line = text.split('\n').find((l) => l.includes(`item=${item.id}`)) ?? '';
    expect(line).not.toContain('shown=owner');
  });

  it('a `queue ask` with no report card is refused; with one it becomes a card in the Super chat', async () => {
    planAsk(reg(C1, 'plan'), 'req-plan');
    await vi.waitFor(async () => expect(await itemOf('req-plan')).toBeDefined(), W);
    const id = (await itemOf('req-plan'))!.id;
    const bare = await queueAsk(id);
    expect(bare.status).toBe(400);
    expect(JSON.stringify(bare.json)).toContain('plan_report_missing');
    expect((await itemOf('req-plan'))?.state).toBe('pending');
    // The Super wrote only a pointer before asking: the report card carries the summary, so the
    // card goes with no warning (owner 2026-11-18: the summary stands in ONE place).
    superSays(POINTER);
    const ok = await queueAsk(id, ['web-plan']);
    expect(ok.status).toBe(200);
    expect(out(ok).warning).toBeUndefined();
    const s = await readSuperState(root);
    expect(openOwnerQuestions(s.queue).map((q) => q.id)).toContain(id);
  });

  it('a chat he put in Plan himself (no plan in its record) goes through the Super too', async () => {
    planAsk(reg(C2, 'plan'), 'req-adopted');
    await vi.waitFor(async () => expect(await itemOf('req-adopted')).toBeDefined(), W);
    expect((await itemOf('req-adopted'))?.direct).toBeUndefined();
  });

  it('a non-plan child keeps its direct path', async () => {
    askQuestion(reg(C2), 'req-mx');
    await vi.waitFor(async () => expect(await itemOf('req-mx')).toBeDefined(), W);
    expect((await itemOf('req-mx'))?.direct).toBe(true);
  });
});

describe('the pure checks', () => {
  it('refuses a plan question with no report card only', () => {
    expect(planReportRefusal('plan', 0)).toBe(PLAN_REPORT_REFUSAL);
    expect(planReportRefusal('plan', 1)).toBeNull();
    expect(planReportRefusal('develop', 0)).toBeNull();
    expect(planReportRefusal(undefined, 0)).toBeNull();
  });
  it('the refusal says whose question it is and that the report alone carries the summary', () => {
    expect(PLAN_REPORT_REFUSAL).toContain('A question that is yours (it changes no screen and stays on his machine) you answer yourself');
    expect(PLAN_REPORT_REFUSAL).toContain('The report carries the summary: your text does not repeat it.');
    expect(PLAN_REPORT_REFUSAL).not.toContain('same summary');
  });
});

// Owner 2026-12-02 ("önce soru sorma sonra açıklama yapma sorunu devam ediyor gibi"): an event
// turn's card asked "what do we do?" with no word of what happened. A question to him now comes
// only after text of the same turn: the finding it rests on.
describe('the finding comes before the card (2026-12-02)', { timeout: 30_000 }, () => {
  const FINDING = 'Özlem Hoca wants Ali Berke\'s package at 4,000 instead of 4,750. If her office edits it, the parent sees a wrong debt; if we do it, the parent sees 4,000.';
  async function superAsk() {
    const r = res();
    await handleSuperVerb(req({ text: 'Do we lower it?', options: ['Yes', 'Ask her first'] }), r, { verb: 'ask' });
    return r;
  }

  it('a `queue ask` with no text in the turn is refused and leaves the question open; with the finding it goes', async () => {
    askQuestion(reg(C2), 'req-price', 'Lower the package?');
    await vi.waitFor(async () => expect(await itemOf('req-price')).toBeDefined(), W);
    const id = (await itemOf('req-price'))!.id;
    const bare = await queueAsk(id);
    expect(bare.status).toBe(400);
    expect(JSON.stringify(bare.json)).toContain('finding_missing');
    expect((await itemOf('req-price'))?.state).not.toBe('escalated');
    superSays(FINDING);
    const ok = await queueAsk(id);
    expect(ok.status).toBe(200);
    expect((await itemOf('req-price'))?.state).toBe('escalated');
  });

  it('a `super ask` with no text in the turn is refused; the text of an EARLIER turn does not count', async () => {
    superSays(FINDING);
    handles.get(SUPER)!.observe({ type: 'result' });
    const bare = await superAsk();
    expect(bare.status).toBe(400);
    expect(JSON.stringify(bare.json)).toContain('finding_missing');
    expect((await readSuperState(root)).queue.some((q) => q.kind === 'ask')).toBe(false);
    superSays(FINDING);
    const ok = await superAsk();
    expect(ok.status).toBe(200);
    expect((await readSuperState(root)).queue.some((q) => q.kind === 'ask' && q.state === 'escalated')).toBe(true);
  });

  it('a finding written only as THINKING is refused, and the refusal says it went into thinking (field 2026-12-03)', async () => {
    const superThinks = (thinking: string) => handles.get(SUPER)!.observe({ type: 'assistant', message: { content: [{ type: 'thinking', thinking }] } } as never);
    // An earlier turn's thinking is never quoted in this turn's refusal.
    superThinks('Old turn thought.');
    handles.get(SUPER)!.observe({ type: 'result' });
    const plain = await superAsk();
    expect(plain.status).toBe(400);
    expect(JSON.stringify(plain.json)).not.toContain('thinking only');
    superThinks('Sağ panel şeridi için üç yöntem hazırladım ve önerim A.');
    const thought = await superAsk();
    expect(thought.status).toBe(400);
    const body = JSON.stringify(thought.json);
    expect(body).toContain('finding_missing');
    expect(body).toContain('thinking only');
    expect(body).toContain('Sağ panel şeridi için üç yöntem');
    expect((await readSuperState(root)).queue.some((q) => q.kind === 'ask')).toBe(false);
    superSays(FINDING);
    const ok = await superAsk();
    expect(ok.status).toBe(200);
  });

  // Field 2026-12-04 (Super 554b59b6, 21:27-21:28): the frames of that event turn, replayed. Its
  // last TEXT was a `re:` reply section 18 minutes earlier; in the event turn every "finding" went
  // out as a second, non-empty thinking block after an empty signed one, and the generic refusal
  // came back four times. Now the refusal names both ways it failed, and a real text written in
  // the event turn between its tool calls lets the same card go.
  it('an event turn: the refusal names the thinking AND the earlier turn\'s text; text between tool calls passes (field 2026-12-04)', async () => {
    const sup = handles.get(SUPER)!;
    sup.observe({ type: 'assistant', message: { content: [{ type: 'text', text: '<!-- re:jow7b8 -->\n**Plan işini başlattım.** Kod senin onayından önce yazılmayacak.' }] } } as never);
    sup.observe({ type: 'result' });
    sup.userSent?.('[super events] batch=b-1 items=1\nchild e3a5da49 finished (plan)');
    sup.observe({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu-read', name: 'Bash', input: { command: 'dreamcontext super read e3a5da49' } }] } } as never);
    sup.observe({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-read', content: 'Plan ve çizimler hazır.' }] } } as never);
    sup.observe({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: '', signature: 'sig' }] } } as never);
    sup.observe({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Widget planı ve çizimler hazır, ürün kodu henüz yazılmadı.\n\n', signature: 'sig' }] } } as never);
    const refused = await superAsk();
    expect(refused.status).toBe(400);
    const body = String((refused.json as { message?: unknown }).message ?? JSON.stringify(refused.json));
    expect(body).toContain('thinking only');
    expect(body).toContain('Widget planı ve çizimler hazır');
    expect(body).toContain('earlier turn');
    expect(body).toContain('Plan işini başlattım');
    expect(body).not.toContain('re:jow7b8');
    expect((await readSuperState(root)).queue.some((q) => q.kind === 'ask')).toBe(false);
    // The finding as visible text, written after a tool call of the same event turn.
    sup.observe({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu-state', name: 'Bash', input: { command: 'dreamcontext super state' } }] } } as never);
    sup.observe({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-state', content: 'ok' }] } } as never);
    sup.observe({ type: 'assistant', message: { content: [{ type: 'text', text: '<!-- re:jow7b8 -->\nPlan istediğin iki yeteneği kapsıyor; halo-lamba widget\'ı aynı kalacak, wallet yeniden çizilecek.' }] } } as never);
    const ok = await superAsk();
    expect(ok.status).toBe(200);
  });

  // Field 2026-12-05 (Super c0155629, 16:32): under Claude Code's `updates` thinking display the
  // finding written before `super ask` came as a `thinking` block whose signature names the kind
  // `narration` (the heads below are the field's own signature heads; a real thought names
  // `thinking` and is redacted). Narration is words to the reader: it is the finding. A real
  // thought with words is still refused as thinking only.
  const NARRATION_SIG = 'CAQSrAoKEQgUGAI4AUIJbmFycmF0aW9uEgw=';
  const THINKING_SIG = 'CAQStwcKEAgUGAI4AUIIdGhpbmtpbmcSDA==';
  it('an event turn: a narration block written before the card is the finding; a real thought is not (field 2026-12-05)', async () => {
    const sup = handles.get(SUPER)!;
    sup.observe({ type: 'assistant', message: { content: [{ type: 'text', text: '<!-- re:t2gzw8 -->\n**Telefonda harf yerine gerçek fotoğraflar gelecek.**' }] } } as never);
    sup.observe({ type: 'result' });
    sup.userSent?.('[super events] batch=b-2 items=1\nchild 68c9699b asks');
    sup.observe({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: '', signature: THINKING_SIG }] } } as never);
    sup.observe({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Bunu kendime not ediyorum, sahibe değil.', signature: THINKING_SIG }] } } as never);
    const refused = await superAsk();
    expect(refused.status).toBe(400);
    const body = String((refused.json as { message?: unknown }).message ?? '');
    expect(body).toContain('thinking only');
    expect(body).toContain('Bunu kendime not ediyorum');
    sup.observe({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: '', signature: THINKING_SIG }] } } as never);
    sup.observe({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Telefondaki ajanda için üç yön çizdim; önerim A, çünkü senin fikrinden geliyor.', signature: NARRATION_SIG }] } } as never);
    const ok = await superAsk();
    expect(ok.status).toBe(200);
  });

  it('narration reads as text and never as thinking; an unsigned or empty thinking stays thinking', () => {
    const frame = { type: 'assistant', message: { content: [
      { type: 'thinking', thinking: '', signature: THINKING_SIG },
      { type: 'thinking', thinking: 'Söylenen güncelleme.', signature: NARRATION_SIG },
      { type: 'thinking', thinking: 'Gerçek düşünce.', signature: THINKING_SIG },
      { type: 'thinking', thinking: 'İmzasız düşünce.' },
      { type: 'text', text: 'Son söz.' },
    ] } };
    expect(assistantText(frame)).toBe('Söylenen güncelleme.\nSon söz.');
    expect(assistantThinking(frame)).toBe('Gerçek düşünce.\nİmzasız düşünce.');
    expect(isNarrationBlock({ type: 'thinking', thinking: '  ', signature: NARRATION_SIG })).toBe(false);
    expect(isNarrationBlock({ type: 'thinking', thinking: 'x', signature: 'not base64 !!' })).toBe(false);
  });

  it('the text of an earlier turn alone is named as such, with no thinking note', async () => {
    superSays('Dün yazdığım özet.');
    handles.get(SUPER)!.observe({ type: 'result' });
    const r = await superAsk();
    expect(r.status).toBe(400);
    const body = JSON.stringify(r.json);
    expect(body).toContain('earlier turn');
    expect(body).toContain('Dün yazdığım özet');
    expect(body).not.toContain('thinking only');
  });

  it('a reply mark alone is no finding', async () => {
    superSays('<!-- re:abc123 -->');
    const bare = await superAsk();
    expect(bare.status).toBe(400);
  });

  it('the pure check fails open when the chat is not held here, and the refusal says what the finding is', () => {
    expect(findingFirstRefusal(null)).toBeNull();
    expect(findingFirstRefusal(true)).toBeNull();
    expect(findingFirstRefusal(false)).toBe(FINDING_FIRST_REFUSAL);
    expect(findingFirstRefusal(true, 'thought')).toBeNull();
    expect(findingFirstRefusal(false, 'A  long\nthought')).toMatch(/^This turn wrote thinking only, no text: "A long thought…".*he never sees thinking/);
    expect(findingFirstRefusal(false, 'x')).toContain(FINDING_FIRST_REFUSAL);
    expect(findingFirstRefusal(true, null, 'old')).toBeNull();
    expect(findingFirstRefusal(false, null, 'Old  reply')).toMatch(/^Your last text \("Old reply…"\) was written in an earlier turn: a new message \(an event batch too\) starts a new turn/);
    expect(findingFirstRefusal(false, 't', 'o')).toMatch(/^This turn wrote thinking only.*Your last text \("o…"\) was written in an earlier turn.*Not sent:/);
    expect(FINDING_FIRST_REFUSAL).toMatch(/2-4 plain sentences/);
    expect(FINDING_FIRST_REFUSAL).toMatch(/Not the question, not its options, not that a card waits/);
    expect(FINDING_FIRST_REFUSAL).toMatch(/event turn/);
  });

  it('every prompt the Super reads asks for the finding before the card, and none says a card stands alone', () => {
    expect(BATCH_LAST_LINE).toMatch(/BEFORE the card write the finding it rests on/);
    expect(BATCH_LAST_LINE).not.toMatch(/its card alone/);
    expect(OWNER_VOICE).toMatch(/the finding it rests on in 2-4 sentences/);
    expect(OWNER_VOICE).not.toMatch(/says in one line that one waits/);
    expect(PLAN_QUESTION_LINE).toMatch(/your text is the finding the decision rests on/);
    expect(superBriefing()).toMatch(/Every card comes after its FINDING/);
    expect(superBriefing()).not.toMatch(/its card alone/);
  });
});
