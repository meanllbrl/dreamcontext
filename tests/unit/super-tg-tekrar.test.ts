/**
 * Telegram crowded and repeating (owner 25 Nov, "telegram mesajları hala kalabalık ve tekrara
 * düşüyor neden"). Each cause is pinned at the server, never left to the Super's prompt:
 *   1. a child's exit right after its told `done` is no second awaited=owner result;
 *   2. the owner-text gate never asks again for a line of a folded turn the phone was never to get;
 *   3. a child's handoff (its turn that rotated the pane) is no `done` at all: the job goes on;
 *   4. a recap turn's retelling stays off the phone (telegram-hub.test.ts).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _resetChatRegistry, registerChat, type ChatEntry } from '../../src/lib/assistant/chat-registry.js';
import { writeHandoffRecord, type HandoffRecord } from '../../src/lib/context-watch.js';
import {
  _openEventTurnForTests, _resetSuperInbox, goneAfterDone, markSuperEventTurn, reconcileDraft, rotationTurnEnd,
  superBatchText, superTurnMark, ROTATION_SETTLE_GRACE_MS, ROTATION_TURN_SLACK_MS,
} from '../../src/lib/super/inbox.js';
import { sanitizeSuperState } from '../../src/lib/super/store.js';
import { emptySuperState, type SuperQueueItem, type SuperState } from '../../src/lib/super/types.js';
import { ownerTextFeedback } from '../../src/lib/super/owner-text-gate.js';
import { CardFeedbackTracker } from '../../src/server/card-feedback.js';

const SID = '11111111-2222-3333-4444-555555555555';
let dir: string;
let root: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tg-tekrar-'));
  root = join(dir, '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  _resetChatRegistry();
  _resetSuperInbox();
});
afterEach(() => {
  markSuperEventTurn(SID, false);
  _resetSuperInbox();
  rmSync(dir, { recursive: true, force: true });
});

const item = (o: Partial<SuperQueueItem>): SuperQueueItem => ({ id: 'q-x', sessionId: SID, kind: 'done', state: 'pending', createdAt: 1, ...o });
function state(over: Partial<SuperState> = {}): SuperState {
  return {
    ...emptySuperState(), session: 'sup', enabled: true,
    children: { [SID]: { sessionId: SID, brief: 'B seçeneği', adopted: true, startedAt: 1, awaited: true, origin: '9bjkoo', row: 'done', rowAt: 100 } },
    ...over,
  } as SuperState;
}

describe('1. a gone after a done of the same child is no second awaited result', () => {
  it('a done queued at or after the row went done makes the exit quiet; none, or an older one, does not', () => {
    expect(goneAfterDone(state({ queue: [item({ id: 'q-d', state: 'done', createdAt: 100 })] }), SID)).toBe(true);
    expect(goneAfterDone(state({ queue: [item({ id: 'q-d', state: 'pending', createdAt: 50 })] }), SID)).toBe(true);
    expect(goneAfterDone(state({ queue: [] }), SID)).toBe(false);
    expect(goneAfterDone(state({ queue: [item({ id: 'q-d', state: 'done', createdAt: 50 })] }), SID)).toBe(false);
    // It was working when it died: the exit is the news.
    const working = state({ queue: [item({ id: 'q-d', state: 'done', createdAt: 100 })] });
    working.children[SID].row = 'working';
    expect(goneAfterDone(working, SID)).toBe(false);
  });

  it('the event line of a quiet gone carries no awaited=owner and no ref; a gone without a told done still does', () => {
    const quiet = superBatchText(root, state(), [item({ id: 'q-g', kind: 'gone', afterDone: true })], 'b-1');
    const line = quiet.split('\n').find((l) => l.startsWith('- item=q-g'))!;
    expect(line).toContain('event=gone');
    expect(line).not.toContain('awaited=owner');
    expect(line).not.toContain('ref=9bjkoo');
    // No "tell him its result" rule rides the turn either.
    expect(quiet).not.toContain('says awaited=owner is a job the owner started');
    const news = superBatchText(root, state(), [item({ id: 'q-g', kind: 'gone' })], 'b-2');
    expect(news).toContain('event=gone awaited=owner origin=9bjkoo');
  });

  it('the mark survives the record write, only on a gone', () => {
    const raw = { ...state(), queue: [item({ id: 'q-g', kind: 'gone', afterDone: true }), item({ id: 'q-d', kind: 'done', afterDone: true })] };
    const clean = sanitizeSuperState(JSON.parse(JSON.stringify(raw)));
    expect(clean.queue.find((q) => q.id === 'q-g')?.afterDone).toBe(true);
    expect(clean.queue.find((q) => q.id === 'q-d')).not.toHaveProperty('afterDone');
  });
});

describe('2. the owner-text gate never asks again for a line the phone was never to get', () => {
  const isOwnerProse = (t: string) => /<!-- re:/.test(t) || t.length >= 280;
  const english = 'I approved the round-3 designer\'s request to edit and render its own mockup files.';

  it('a folded turn\'s short English line is dropped, not asked again in Turkish', () => {
    expect(ownerTextFeedback([english], { lang: 'Turkish', isOwnerProse, quiet: [true] })).toBeNull();
    // The same line in a turn for him is still asked again.
    expect(ownerTextFeedback([english], { lang: 'Turkish', isOwnerProse, quiet: [false] })).toMatch(/not in Turkish/);
    expect(ownerTextFeedback([english], { lang: 'Turkish', isOwnerProse })).toMatch(/not in Turkish/);
  });

  it('owner prose in a folded turn reaches his phone, so a wrong language there is still asked again', () => {
    expect(ownerTextFeedback([`<!-- re:abc123 -->\n${english}`], { lang: 'Turkish', isOwnerProse, quiet: [true] })).toMatch(/not in Turkish/);
  });

  it('the tracker reads the fold as each text comes', () => {
    let folded = true;
    const t = new CardFeedbackTracker({ lang: () => 'Turkish', isOwnerProse, undelivered: () => [], quiet: () => folded });
    const frame = (text: string) => ({ type: 'assistant', parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text }] } });
    t.noteFrame(frame(english));
    expect(t.atResult(true)).toBeNull();
    folded = false;
    t.noteFrame(frame(english));
    expect(t.atResult(true)).toMatch(/owner-text-gate/);
  });
});

describe('2b. a recap turn: only its owed sections face the phone, so only those are judged', () => {
  const isOwnerProse = (t: string) => /<!-- re:/.test(t) || t.length >= 280;
  const retell = 'Option B is ready. A and C finished drawing and both wait for your permission to take their screenshots. Two permission cards sit on your bar on the Mac. Allow both and I will open the three side by side and ask which one you want once they are complete.';
  const frame = (text: string) => ({ type: 'assistant', parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text }] } });

  it('an English retelling is never asked again; an English owed section in it is', () => {
    const t = new CardFeedbackTracker({ lang: () => 'Turkish', isOwnerProse, undelivered: () => [], quiet: () => true, recap: () => true });
    t.noteFrame(frame(retell));
    expect(t.atResult(true)).toBeNull();
    t.noteFrame(frame(`${retell}\n\n<!-- re:abc123 -->\nThe job you asked for finished and its report is on your screen now.`));
    expect(t.atResult(true)).toMatch(/not in Turkish/);
  });
});

describe('3. a child\'s handoff is no done: the same job goes on in a fresh session', () => {
  const base: HandoffRecord = { task: 'wb-build', title: 'Whiteboard', at: '2026-11-24T22:19:30.000Z', contextTokens: 259_000, fromSession: SID, tab: SID };
  const entry = (endedAt: number) => ({ lastTurn: { endedAt: new Date(endedAt).toISOString(), interrupted: false, resultSeq: 1 } }) as unknown as ChatEntry;
  const ACTED = Date.parse('2026-11-24T22:20:11.000Z');

  it('the turn that ended at the rotation is the rotation\'s; a fresh session\'s turn minutes later is a real end', () => {
    writeHandoffRecord(root, SID, { ...base, actedAt: new Date(ACTED).toISOString() });
    // Field 22:20: the old turn ended at the very result that rotated, the done came 2 s later.
    expect(rotationTurnEnd(root, SID, entry(ACTED - 300), ACTED + 2_000)).toBe(true);
    expect(rotationTurnEnd(root, SID, entry(ACTED + ROTATION_TURN_SLACK_MS - 1), ACTED + 20_000)).toBe(true);
    // Field 16:03 -> 16:06: the fresh session finished the job three minutes later; that result is his.
    expect(rotationTurnEnd(root, SID, entry(ACTED + 3 * 60_000), ACTED + 3 * 60_000 + 2_000)).toBe(false);
    // A fresh session that never got going does not hold the row forever.
    expect(rotationTurnEnd(root, SID, entry(ACTED), ACTED + ROTATION_SETTLE_GRACE_MS + 1)).toBe(false);
  });

  it('no rotation, or the Super\'s own record, is never a handoff', () => {
    expect(rotationTurnEnd(root, SID, entry(ACTED), ACTED + 2_000)).toBe(false);
    writeHandoffRecord(root, SID, base);
    expect(rotationTurnEnd(root, SID, entry(ACTED), ACTED + 2_000)).toBe(false);
    writeHandoffRecord(root, SID, { ...base, kind: 'super', actedAt: new Date(ACTED).toISOString() });
    expect(rotationTurnEnd(root, SID, entry(ACTED), ACTED + 2_000)).toBe(false);
  });

  it('the settle keeps the row working and queues no done; without the rotation it queues the awaited done', () => {
    const h = registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'develop' });
    h.userSent('');
    h.observe({ type: 'result' });
    const now = Date.now();
    const s = state();
    s.children[SID].row = 'working';
    s.children[SID].rowAt = now - 60_000;
    writeHandoffRecord(root, SID, { ...base, actedAt: new Date(now).toISOString() });
    reconcileDraft(s, now + 5_000, () => false, root);
    expect(s.children[SID].row).toBe('working');
    expect(s.queue.filter((q) => q.kind === 'done')).toEqual([]);

    rmSync(join(root, 'state'), { recursive: true, force: true });
    mkdirSync(join(root, 'state'), { recursive: true });
    const plain = state();
    plain.children[SID].row = 'working';
    plain.children[SID].rowAt = now - 60_000;
    reconcileDraft(plain, now + 5_000, () => false, root);
    expect(plain.children[SID].row).toBe('done');
    expect(plain.queue.filter((q) => q.kind === 'done')).toHaveLength(1);
  });
});

describe('4. a recap turn is marked as one where the text is emitted', () => {
  it('superTurnMark says recap only for a recap turn', () => {
    _openEventTurnForTests(SID, 'b-1', root, true);
    expect(superTurnMark(SID)).toEqual({ event: true, batch: 'b-1', recap: true });
    _openEventTurnForTests(SID, 'b-2', root);
    expect(superTurnMark(SID)).toEqual({ event: true, batch: 'b-2' });
  });
});
