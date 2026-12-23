/**
 * A chat row tells, at a glance and live, its last line, that it works, that it waits on the owner
 * and how many replies he has not read: the same on the Mac's side menu and the phone's chat list
 * (owner 2026-12-11, "sen şu an çalışıyorsun ama burası boş okunmamış mesaj sayısı falan da yok").
 *
 * - the live chat finds its registry entry by its pin too (the Super's pin outlives every handoff);
 * - the Super row's state comes from its chat AND the record's facts, the Mac side menu's own rule;
 * - the phone row's mark is one rule over every kind (Super, member, tab);
 * - the chat's ONE read line: seeing the bottom (any device) or writing in it reads what came before,
 *   so the Unread divider never sits above messages he answered.
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveChatEntries, liveChatState } from '../../src/server/routes/agent-chat.js';
import { phoneLiveChats, superRowState, type PhoneSuperRecord } from '../../src/lib/super/phone-mirror.js';
import { superRowFacts, seededTail } from '../../src/lib/super/row-facts.js';
import { superRowMarks } from '../../dashboard/src/components/sleepy/super/sessionHome.js';
import { rosterSummary } from '../../src/server/routes/agent-sessions.js';
import { noteMemberTurnEnd, noteOwnerWrote } from '../../src/lib/super/inbox.js';
import { superKey } from '../../src/lib/super/store.js';
import { readReadMarks, unseenReplies } from '../../src/lib/super/read-marks.js';
import { homeRows, phoneRowMark, activityRows } from '../../dashboard/src/components/sleepy/phoneHome.js';
import { injectedTurnOf, mergeMarks, ownerWroteAt, readFloor, readMarksOf, SERVER_WRITTEN_OPENINGS, serverWrote, unreadOf, type UnreadUnit } from '../../dashboard/src/components/sleepy/super/superUnread.js';
import { humanTurn, isServerContinuationText, SERVER_CONTINUATION_OPENINGS } from '../../src/lib/usage-readers.js';
import { handoffContinuePrompt } from '../../src/lib/context-watch.js';
import { isOwnSend } from '../../dashboard/src/components/sleepy/chat/ownSend.js';
import { turnAnswersOwner } from '../../dashboard/src/components/sleepy/super/superUnread.js';
import type { LiveChatsWire, SuperChatWire } from '../../dashboard/src/components/handsfree/macContract.js';
import type { StackTab } from '../../dashboard/src/components/sleepy/phoneStack.js';
import type { SuperState } from '../../src/lib/super/types.js';

const PIN = 'a9a6e9a6-d511-4b86-b7d9-67a945cb8d76';
const NOW_SESSION = '3bf7cf43-7ea4-4202-97c7-2acfe2bb1cd1';

describe('a live chat finds its registry entry by its pin', () => {
  it('after a handoff the entry runs another Claude session under the same pin', () => {
    const registry = [
      { sessionId: PIN, conversationId: NOW_SESSION, status: 'asking' as const },
      { sessionId: 'other', conversationId: 'other', status: 'working' as const },
    ];
    const entries = liveChatEntries(registry, PIN);
    expect(entries).toHaveLength(1);
    expect(liveChatState(false, entries.map((e) => e.status))).toBe('asking');
    // The old match (conversation id only) found nothing: the row was blank and idle.
    expect(registry.filter((r) => r.conversationId === PIN)).toHaveLength(0);
    // A plain chat whose pin is its conversation still matches once.
    expect(liveChatEntries([{ sessionId: 'x', conversationId: 'x' }], 'x')).toHaveLength(1);
  });
});

describe('the Super row: its chat raised by the record facts', () => {
  const idleRow = { state: 'idle' as const, busy: false, lastLine: null, updatedAt: 100 };
  it('a child at work makes it working; a question waiting makes it asking', () => {
    expect(superRowState(idleRow, { working: 2, asking: false, unread: 0, lastLine: null, lastAt: null }).state).toBe('working');
    expect(superRowState(idleRow, { working: 2, asking: true, unread: 0, lastLine: null, lastAt: null }).state).toBe('asking');
    expect(superRowState({ ...idleRow, busy: true }, undefined).state).toBe('working');
    expect(superRowState(idleRow, undefined).state).toBe('idle');
  });
  it('the live line wins; else the stored reply line; the count and the newest time travel', () => {
    const facts = { working: 0, asking: false, unread: 3, lastLine: 'sleep is done', lastAt: 500 };
    expect(superRowState(idleRow, facts)).toEqual({ state: 'idle', lastLine: 'sleep is done', updatedAt: 500, unread: 3 });
    expect(superRowState({ ...idleRow, lastLine: 'live words' }, facts).lastLine).toBe('live words');
    expect(superRowState(null, facts)).toMatchObject({ lastLine: 'sleep is done', updatedAt: 500, unread: 3 });
    expect(superRowState(idleRow, { ...facts, unread: 0 })).not.toHaveProperty('unread');
  });
  it('phoneLiveChats puts the facts on the wire row', () => {
    const records = new Map<string, PhoneSuperRecord>([['acme', {
      session: PIN, enabled: true, children: [],
      facts: { working: 1, asking: false, unread: 2, lastLine: 'on it', lastAt: 50 },
    }]]);
    const chats = [{ conversationId: PIN, vault: 'acme', title: 'Super Agent', busy: false, state: 'idle' as const, lastLine: null, updatedAt: 40 }];
    const { supers, chats: own } = phoneLiveChats(chats, records);
    expect(own).toHaveLength(0);
    expect(supers[0]).toMatchObject({ live: true, state: 'working', lastLine: 'on it', unread: 2, updatedAt: 50 });
  });
  it('the Mac side menu reads the same facts (rosterSummary = superRowFacts)', () => {
    const state = {
      enabled: true, session: PIN,
      children: { c1: { row: 'working', startedAt: 1 }, c2: { row: 'working', startedAt: 1, endedAt: 5 } },
      queue: [{ id: 'q1', kind: 'owner', state: 'pending', createdAt: 1, sessionId: 'c1' }],
    } as unknown as SuperState;
    const runs = () => true;
    const facts = superRowFacts(state, runs);
    const roster = rosterSummary({ sessions: [], windows: [] } as never, state, runs);
    expect(facts).toEqual({ working: 1, asking: true, waiting: 0 });
    expect({ working: roster.superWorking, asking: roster.superAsking, waiting: roster.superWaiting }).toEqual(facts);
  });
  it('a stall never makes the row ask, on the server and in the window alike (owner 2026-12-16)', () => {
    const stall = { id: 'q2', kind: 'owner', own: true, state: 'escalated', createdAt: 1, sessionId: PIN, ofTurn: true, wait: { kind: 'stalled', id: 'st-r1' }, ownerText: 'Yarın devam ederim.' };
    const mirrorStall = { id: 'q3', kind: 'member', of: 'owner', member: 'turing', state: 'pending', createdAt: 1, sessionId: 'm1', wait: { kind: 'stalled', id: 'st-r2' } };
    const state = { enabled: true, session: PIN, children: {}, queue: [stall, mirrorStall] } as unknown as SuperState;
    expect(superRowFacts(state, () => false).asking).toBe(false);
    expect(superRowMarks(state).asking).toBe(false);
    const withQuestion = { ...state, queue: [...state.queue, { id: 'q4', kind: 'owner', state: 'pending', createdAt: 1, sessionId: 'c1' }] } as unknown as SuperState;
    expect(superRowFacts(withQuestion, () => false).asking).toBe(true);
    expect(superRowMarks(withQuestion).asking).toBe(true);
  });
  it('a row with no line anywhere reads its transcript once per change, hit or miss', () => {
    let reads = 0;
    const read = () => { reads += 1; return { line: `reply ${reads}`, at: reads }; };
    let stamp = 'a';
    const tail = () => seededTail('/r', 'doc-session', read, () => stamp);
    expect(tail()).toEqual({ line: 'reply 1', at: 1 });
    expect(tail()).toEqual({ line: 'reply 1', at: 1 });
    expect(reads).toBe(1);
    // The chat moved on (its transcript changed): read again, never a line from days ago.
    stamp = 'b';
    expect(tail()).toEqual({ line: 'reply 2', at: 2 });
    expect(seededTail('/r', null, read)).toEqual({ line: null, at: null });
  });
});

describe('the phone row mark: one rule for every kind', () => {
  const superWire = (over: Partial<SuperChatWire>): SuperChatWire => ({
    conversationId: PIN, vault: 'acme', title: null, busy: false, state: 'idle', lastLine: null, updatedAt: 1,
    live: true, jobs: [], runningIds: [], childIds: [], ...over,
  });
  const rowsFor = (s: SuperChatWire, tabs: StackTab[] = []) => homeRows({ vault: 'acme', tabs, projects: ['acme'], live: { chats: [], draining: [], supers: [s] } as LiveChatsWire });
  it('the Super: working, its unread count, its line', () => {
    const [row] = rowsFor(superWire({ state: 'working', unread: 4, lastLine: 'running the sleep' }));
    expect(phoneRowMark(row)).toEqual({ state: 'working', unread: 4 });
    expect(row.line).toBe('running the sleep');
  });
  it('a question waits on him even while the Mac runs no Super chat', () => {
    const [row] = rowsFor(superWire({ live: false, state: 'asking' }));
    expect(phoneRowMark(row).state).toBe('asking');
  });
  it('a tab with a reply he has not looked at counts one, as the Mac drawer flags it', () => {
    const t: StackTab = { id: 't1', paneId: 'p', title: 'chat', claudeId: 'c1', attention: true, info: { kind: 'idle', label: 'idle' } as StackTab['info'] };
    const rows = rowsFor(superWire({}), [t]);
    const tabRow = rows.find((r) => r.kind === 'open')!;
    expect(phoneRowMark(tabRow)).toEqual({ state: 'idle', unread: 1 });
  });
  it('a member keeps its own count and state', () => {
    const rows = activityRows([], undefined, [{ vault: 'acme', members: [{ slug: 'doc', unread: 2, ownerWorking: 1, lastLine: 'hi', lastAt: 9 }] }]);
    expect(phoneRowMark(rows[0])).toEqual({ state: 'working', unread: 2 });
  });
});

describe('the chat\'s one read line (the Unread divider)', () => {
  const unit = (key: string, ts: number): UnreadUnit => ({ key, ts, itemId: key, question: null });
  const units = [unit('t:a', 100), unit('t:b', 200), unit('t:c', 300)];
  it('seenAt reads everything at or before it, whatever the per-message marks say', () => {
    expect(unreadOf(units, { since: 0, read: [] }).map((u) => u.key)).toEqual(['t:a', 't:b', 't:c']);
    expect(unreadOf(units, { since: 0, read: [], seenAt: 200 }).map((u) => u.key)).toEqual(['t:c']);
  });
  it('his own newest message reads what came before it (writing is reading)', () => {
    const items = [
      { kind: 'text', id: 'a', text: 'reply', ts: 100, done: true },
      { kind: 'user', id: 'u1', text: 'Selam', ts: 250 },
      { kind: 'user', id: 'e1', text: '[super events] batch=b items=1', ts: 290 },
    ];
    expect(ownerWroteAt(items)).toBe(250);
    expect(unreadOf(units, { since: 0, read: [] }, ownerWroteAt(items)).map((u) => u.key)).toEqual(['t:c']);
    expect(readFloor({ since: 10, seenAt: 20 }, 5)).toBe(20);
  });
  it('a turn nobody typed (a limit-reset continue, a restart note) reads nothing; the list mirrors the server', () => {
    const items = [
      { kind: 'user', id: 'u1', text: 'Selam', ts: 150 },
      { kind: 'user', id: 's1', text: 'The usage limit that stopped this chat has reset. Go on.', ts: 280 },
    ];
    expect(ownerWroteAt(items)).toBe(150);
    for (const p of SERVER_WRITTEN_OPENINGS) expect(isServerContinuationText(`${p} x`), p).toBe(true);
    for (const p of SERVER_CONTINUATION_OPENINGS) expect(serverWrote(`${p} x`), p).toBe(true);
    expect(serverWrote('Selam')).toBe(false);
  });
  it('a rotation\'s handoff prompt is never his bubble: one "New session" line; his own messages stay bubbles', () => {
    // Owner 2026-12-12 (phone screenshot): the English handoff prompt sat at the top of his Super chat.
    const kinds = ['super', 'job', undefined] as const;
    for (const kind of kinds) {
      const prompt = handoffContinuePrompt({ task: 'x', title: 'X', kind });
      expect(injectedTurnOf(prompt), String(kind)).toBe('fresh');
      expect(serverWrote(prompt)).toBe(true);
      expect(isServerContinuationText(prompt)).toBe(true);
      expect(isOwnSend({ kind: 'user', id: 'h', text: prompt, ts: 1 })).toBe(false);
      // Counted for nobody: no owner turn in the usage readers either.
      expect(humanTurn({ type: 'user', timestamp: '2026-12-12T03:09:00Z', message: { role: 'user', content: [{ type: 'text', text: prompt }] } })).toBeNull();
    }
    // Every other server-written turn draws nothing; the super events and a card answer keep their own drawing.
    expect(injectedTurnOf('The usage limit that stopped this chat has reset. Go on.')).toBe('hidden');
    expect(injectedTurnOf('[dreamcontext] The app was restarted while you were working.')).toBe('hidden');
    expect(injectedTurnOf('[super events] batch=a items=1\n- item=x')).toBeNull();
    expect(injectedTurnOf('[super fresh] x')).toBeNull();
    expect(injectedTurnOf('[super answer] item=abc A')).toBeNull();
    // His real messages: plain, with an About or Reply header, with a picture path, Turkish.
    for (const own of ['Selam', '[About agenda: Ses modeli]\nbunu yap', '[Reply to Super: "x"]\ntamam', '/Users/m/Desktop/a.png bu ne', 'Handoff notunu gördüm, düzelt']) {
      expect(injectedTurnOf(own), own).toBeNull();
      expect(isOwnSend({ kind: 'user', id: 'o', text: own, ts: 1 }), own).toBe(true);
    }
  });
  it('the line travels on the wire and only ever rises in a merge', () => {
    const a = readMarksOf({ since: 1, read: [], seenAt: 300 })!;
    expect(a.seenAt).toBe(300);
    expect(mergeMarks(a, { since: 1, read: [], seenAt: 100 }).seenAt).toBe(300);
    expect(readMarksOf({ since: 1, read: [], seenAt: 'x' })).not.toHaveProperty('seenAt');
  });
});

describe('main\'s replies are counted for the phone list', () => {
  it('an ended turn of a Super not handed over counts nothing (a taken-back record stays cleared)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'main-reply-'));
    try {
      const key = superKey(root, 'main');
      expect(noteMemberTurnEnd(key, { sessionId: 's', status: 'idle', lastTurn: { endedAt: '', interrupted: false, resultSeq: 4, wrote: true }, lastAssistantText: ['Uyku bitti.'] }, 'working', 20)).toBeNull();
      expect(await readReadMarks(root, 'main')).toBeNull();
      // Counting itself (noteReply for main) is pinned in super-member-notify.test.ts.
      expect(unseenReplies(null)).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('the server\'s own turns never move the read line', () => {
    expect(noteOwnerWrote('s', '[super events] batch=b items=1')).toBeNull();
    expect(noteOwnerWrote('s', '[dreamcontext server] The owner allowed it')).toBeNull();
    expect(noteOwnerWrote('s', '   ')).toBeNull();
    // A session that is no Super's moves nothing.
    expect(noteOwnerWrote('not-a-super', 'Selam')).toBeNull();
  });
});

describe('a chat window\'s dot answers only a prompt he typed (okunmadi-sayisi C10)', () => {
  it('a typed prompt flags; a server-written or super-event opening does not', () => {
    expect(turnAnswersOwner([{ kind: 'user', text: 'fix the login' }, { kind: 'text', text: 'Done.' }])).toBe(true);
    expect(turnAnswersOwner([{ kind: 'user', text: 'fix it' }, { kind: 'user', text: '[ran in chat] report', serverPrompt: true }])).toBe(false);
    expect(turnAnswersOwner([{ kind: 'user', text: '[dreamcontext server] The owner allowed it' }])).toBe(false);
    expect(turnAnswersOwner([{ kind: 'user', text: 'x', superEvent: 'done' }])).toBe(false);
    expect(turnAnswersOwner([])).toBe(false);
  });
});
