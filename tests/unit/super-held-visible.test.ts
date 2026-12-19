/**
 * A question held behind the owner's open card is visible to him (bekleyen-soru-gorunur, owner
 * 13 Dec: "bir şeyi planlamışsın, plan bitmiş, eee bana niye söylemiyorsun"). A child's plan
 * question arrived while another card was open; the server held it, and nothing said so.
 *
 * Now, with one card at a time kept:
 *   - Waiting on you lists it as a "Next" row with its job's name AND its words;
 *   - the open card says "1 more decision waiting · <job>" under itself (Mac and phone);
 *   - the Super is told ONCE, at once, to say in one line that it waits after the current card;
 *     its full event still comes with his answer.
 * Fictional project and words (synthetic-fixtures pattern).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-held-visible-home-`);
});

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _resetChatRegistry, registerChat, type ChatHandle } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex, sanitizeSuperState } from '../../src/lib/super/store.js';
import { emptySuperState, type SuperChild, type SuperQueueItem, type SuperState } from '../../src/lib/super/types.js';
import {
  HELD_NOTICE_OPEN, _resetSuperInbox, _superInboxDrained, attachSuperInbox, heldBehindItems, heldNoticeBlock, noteHeld, pumpSuper, startSuperInbox, superTurnEnded,
  writeSuper, type SuperEventFrame, type SuperInbox,
} from '../../src/lib/super/inbox.js';
import { resetWindowControl } from '../../src/lib/window-control.js';
import { heldBehind, superNotepad, type JobLook } from '../../dashboard/src/components/sleepy/super/superHandover.js';
import { phoneBehind } from '../../dashboard/src/components/sleepy/super/usePhoneSuperQuestions.js';

let dir: string;
let root: string;
const SUPER = 'sup-1';
const W = { timeout: 10_000 };

const child = (sid: string, over: Partial<SuperChild> = {}): SuperChild => ({ sessionId: sid, brief: `brief of ${sid}`, adopted: true, startedAt: 1, ...over } as SuperChild);
function makeVault(state: Partial<SuperState>): void {
  root = join(dir, 'acme', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SUPER, enabled: true, ...state }));
}
const reg = (sid: string, mode = 'basic'): ChatHandle => registerChat({ sessionId: sid, conversationId: null, vault: 'acme', mode });
const askQuestion = (h: ChatHandle, requestId: string, question: string) => h.observe({
  type: 'control_request', request_id: requestId,
  request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question, options: [{ label: 'Approve' }, { label: 'Wait' }] }] } },
});
const settle = (h: ChatHandle) => { h.userSent(''); h.observe({ type: 'result' }); };
function fakeInbox() {
  const delivered: Array<{ text: string; event: SuperEventFrame }> = [];
  const inbox: SuperInbox = {
    id: `inbox-${Math.random()}`, sessionId: SUPER, attached: () => true, idle: () => true,
    deliver: async (text, event) => { delivered.push({ text, event }); return true; },
  };
  return { inbox, delivered };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'super-held-visible-'));
  _resetChatRegistry();
  resetSuperIndex();
  _resetSuperInbox();
  resetWindowControl();
});
afterEach(async () => {
  let cap: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([_superInboxDrained(), new Promise((r) => { cap = setTimeout(r, 8_000); })]);
  clearTimeout(cap);
  _resetSuperInbox();
  rmSync(dir, { recursive: true, force: true });
});

const q = (over: Partial<SuperQueueItem>): SuperQueueItem => ({ id: 'q-x', sessionId: 'c1', kind: 'question', state: 'pending', createdAt: 1, ...over } as SuperQueueItem);

describe('what waits behind the open card (server)', () => {
  it('lists a child\'s pending question only while a card is open; never a team job\'s or a direct one', () => {
    const s = sanitizeSuperState({
      ...emptySuperState(), session: SUPER, enabled: true,
      children: { c1: child('c1'), c2: child('c2'), c3: child('c3') },
      queue: [q({ id: 'q-plan', sessionId: 'c2', createdAt: 5, ownerText: 'Plan ready: approve?' })],
    });
    expect(heldBehindItems(s)).toEqual([]);
    // His open card: the Super's own question (a child's escalated one holds only while the child still asks).
    s.queue.push(q({ id: 'q-lang', sessionId: SUPER, kind: 'ask', state: 'escalated', createdAt: 2, ownerText: 'English UI?' }));
    s.queue.push(q({ id: 'q-direct', sessionId: 'c3', createdAt: 6, direct: true }));
    s.queue.push(q({ id: 'q-team', sessionId: 'c3', createdAt: 7, team: 'job-1' }));
    expect(heldBehindItems(s).map((x) => x.id)).toEqual(['q-plan']);
  });

  it('the notice names each held question once; the record keeps `noticed`', () => {
    const s = sanitizeSuperState({
      ...emptySuperState(), session: SUPER, enabled: true,
      children: { c1: child('c1'), c2: child('c2', { brief: 'Slack bots plan' }) },
      queue: [q({ id: 'q-lang', sessionId: SUPER, kind: 'ask', state: 'escalated', createdAt: 2 }), q({ id: 'q-plan', sessionId: 'c2', createdAt: 5, ownerText: 'Plan ready: approve?' })],
    });
    expect(heldNoticeBlock('/x/acme/_dream_context', s)).toBeNull(); // not held yet
    noteHeld(s);
    const block = heldNoticeBlock('/x/acme/_dream_context', s)!;
    expect(block.items).toEqual(['q-plan']);
    expect(block.text.split('\n')[0]).toBe(`${HELD_NOTICE_OPEN} items=1>`);
    expect(block.text).toContain('- item=q-plan child=c2 waits=behind-open-card');
    expect(block.text).toContain('Question: Plan ready: approve?');
    expect(block.text).toMatch(/ONE line of your text/);
    expect(block.text).toMatch(/never a second card/);
    s.held![0].noticed = true;
    expect(heldNoticeBlock('/x/acme/_dream_context', s)).toBeNull();
    const again = sanitizeSuperState(JSON.parse(JSON.stringify(s)));
    expect(again.held).toEqual([{ item: 'q-plan', child: 'c2', kind: 'question', at: 5, noticed: true }]);
  });

  it('scratch run: two questions, the second held; the Super hears it at once, once, and in full with his answer', async () => {
    // Plan children: their questions go through the Super (a plan question is never direct), the
    // way the Slack plan's approval did on 13 Dec.
    makeVault({ children: { c1: child('c1', { brief: 'UI language report', mode: 'plan' }), c2: child('c2', { brief: 'Slack bots plan', mode: 'plan' }) } });
    await startSuperInbox([root]);
    const sup = reg(SUPER, 'super');
    settle(sup);
    const c1 = reg('c1', 'plan');
    const c2 = reg('c2', 'plan');
    const { inbox, delivered } = fakeInbox();
    attachSuperInbox(inbox);
    // The first question: c1 asks, the Super escalates it to him (13 Dec: the UI language card).
    askQuestion(c1, 'req-lang', 'Should the UI be Turkish?');
    await vi.waitFor(async () => expect((await readSuperState(root)).queue.some((x) => x.sessionId === 'c1' && x.kind === 'question')).toBe(true), W);
    await writeSuper(root, (s) => { for (const x of s.queue) if (x.sessionId === 'c1' && x.kind === 'question') { x.state = 'escalated'; x.id = 'q-lang'; } });
    // The Super's turn that read it ends (it asked him with `super queue ask`).
    await vi.waitFor(() => expect(delivered.length).toBeGreaterThan(0), W);
    settle(sup);
    superTurnEnded(SUPER);
    // The second arrives while it is open.
    askQuestion(c2, 'req-plan', 'Slack bots plan is ready. Approve the drawings and outward steps?');
    void pumpSuper(root);
    await vi.waitFor(() => expect(delivered.map((d) => d.text).join('\n')).toContain(HELD_NOTICE_OPEN), W);
    const turn = delivered.find((d) => d.text.includes(HELD_NOTICE_OPEN))!;
    expect(turn.text).toMatch(/- item=q-[a-z0-9-]+ child=c2 waits=behind-open-card/);
    expect(turn.text).toContain('Job: Slack bots plan');
    expect(turn.event.kind).toBe('batch');
    // The question itself is not handed to the Super as an event (one card at a time stays).
    expect(turn.text).not.toMatch(/event=question/);
    const s = await readSuperState(root);
    expect(s.held?.map((h) => h.noticed)).toEqual([true]);
    expect(s.queue.find((x) => x.sessionId === 'c2' && x.kind === 'question')?.state).toBe('pending');
    // The Super's line is the owner's to read (`ownerBatches`).
    expect(s.ownerBatches).toContain((turn.event as { batch: string }).batch);
    // Never told twice.
    const n = delivered.length;
    void pumpSuper(root);
    await new Promise((r) => setTimeout(r, 300));
    expect(delivered.slice(n).some((d) => d.text.includes(HELD_NOTICE_OPEN))).toBe(false);
    // He answers the first card: the held question then reaches the Super in full, as before.
    settle(sup);
    superTurnEnded(SUPER);
    settle(c1);
    await writeSuper(root, (st) => { const x = st.queue.find((i) => i.id === 'q-lang'); if (x) x.state = 'done'; });
    void pumpSuper(root);
    await vi.waitFor(() => expect(delivered.map((d) => d.text).join('\n')).toMatch(/child=c2 event=question/), W);
    const full = delivered.find((d) => /child=c2 event=question/.test(d.text))!;
    expect(full.text).toContain('<super-while-you-asked');
  });
});

describe('what waits behind the open card (window and phone)', () => {
  const look: JobLook = { live: () => null, titleFor: (sid) => (sid === 'c2' ? 'Slack bots plan' : sid), nameFor: (sid) => (sid === 'c2' ? 'Slack bots plan' : ''), superTitle: 'Super' };
  const state = {
    queue: [
      q({ id: 'q-lang', sessionId: 'c1', state: 'escalated', createdAt: 2, ownerText: 'Should the UI be Turkish?' }),
      q({ id: 'q-plan', sessionId: 'c2', createdAt: 5, ownerText: 'Slack bots plan is ready. Approve? (options: Approve | Wait)\nIts card says: The bot answers strangers.\n- A per-person permission profile' }),
    ],
  };

  it('Waiting on you lists the held question as a Next row with its job and its words', () => {
    const rows = superNotepad(state, look).waiting;
    const held = rows.find((r) => r.item === 'q-plan')!;
    expect(held).toMatchObject({ chip: 'queued', text: 'Slack bots plan', line: 'Slack bots plan is ready. Approve?', sid: 'c2' });
    expect(heldBehind(state).map((x) => x.id)).toEqual(['q-plan']);
    // The phone's copy arrives with its line breaks flattened: the row still ends at the question.
    const flat = { ...state, queue: state.queue.map((x) => ({ ...x, ownerText: x.ownerText?.replace(/\n/g, ' ') })) };
    expect(superNotepad(flat, look).waiting.find((r) => r.item === 'q-plan')!.line).toBe('Slack bots plan is ready. Approve?');
  });

  it('nothing open: nothing held, the pending question is the Super\'s alone', () => {
    const only = { queue: [state.queue[1]] };
    expect(heldBehind(only)).toEqual([]);
    expect(superNotepad(only, look).waiting).toEqual([]);
  });

  it('the phone reads the wire\'s list, dropping junk; an older Mac sends none', () => {
    expect(phoneBehind({ behind: [{ id: 'q-plan', name: 'Slack bots plan' }, { id: 5, name: 'x' } as never, null as never] })).toEqual([{ id: 'q-plan', name: 'Slack bots plan' }]);
    expect(phoneBehind({})).toEqual([]);
  });
});
