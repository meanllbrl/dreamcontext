/**
 * The Super's chat stands whole while the server has not confirmed its record (sohbet-yarim, owner
 * 2026-12-24). The kept copy was a read-only list with no composer, and the empty slot under it took
 * half of the column: half a chat for as long as the server was busy. Now it is the whole pane on a
 * session that waits, and the live chat takes over what it holds.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createTranscriptSession, handOverWaiting, keepWaitingAsDraft } from '../../dashboard/src/components/sleepy/transcriptSession';
import { historyChatItem, historyRowKey, keepRowIds, type ChatItem, type ChatSession, type HistoryEntry } from '../../dashboard/src/components/sleepy/chatSession';
import { outboxBubbles, queueAutoDrainable } from '../../dashboard/src/components/sleepy/chat/chatQueue';
import { measureBodyChrome } from '../../dashboard/src/components/sleepy/chat/composerHeight';
import { __resetDraftsForTests, readDraft } from '../../dashboard/src/components/sleepy/chat/composerDrafts';
import { LINK_LOST_MS } from '../../dashboard/src/components/sleepy/chat/linkWatch';
import { hasUnsentText } from '../../dashboard/src/lib/unsentText';
import { publishPendingVoice } from '../../dashboard/src/lib/voice/pendingVoice';
import { addAttachments, armTypedSend, disarmTypedSend, readScratch, setQuote, typedOwnFor } from '../../dashboard/src/components/sleepy/chat/composerScratch';

const box = () => ({ className: 'agent-pane-chat', parentElement: null }) as unknown as HTMLDivElement;
const waiting = (id = 's1') => createTranscriptSession(id, box, { waits: true });
const ROWS: HistoryEntry[] = [
  { kind: 'user', text: 'How is the report?', uuid: 'u1', at: 1000 },
  { kind: 'text', text: 'It is ready.', at: 1100 },
];
const live = (id = 's1') => {
  const sent: Array<{ text: string; own: string | null; opts: unknown }> = [];
  let draft = '';
  const s = {
    claudeId: id, getModel: () => ({ draft }), syncDraft: (t: string) => { draft = t; }, sendText: vi.fn(),
    enqueue: (text: string, opts: unknown) => { sent.push({ text, own: typedOwnFor(text), opts }); },
  } as unknown as ChatSession;
  return { s, sent, draft: () => draft };
};

describe('one box fills the centre column', () => {
  const surface = readFileSync('dashboard/src/components/sleepy/super/SuperSurface.tsx', 'utf8');
  const css = readFileSync('dashboard/src/components/sleepy/super/SuperSurface.css', 'utf8');
  it('the empty live slot takes no room under the held chat', () => {
    expect(surface).toMatch(/data-super-slot="centre" hidden=\{!superSession && !!props\.heldChat\}/);
    expect(css).toMatch(/\.super-slot\[hidden\] \{ display: none; \}/);
  });
});

describe('the waiting session', () => {
  it('reads as the live chat while it connects: a Super, connecting, its kept rows as history', () => {
    const s = waiting();
    s.load(ROWS);
    expect(s).toMatchObject({ status: 'connecting', mode: 'super', claudeId: 's1' });
    expect(s.getModel()).toMatchObject({ historyPending: true, items: [] });
    expect(s.getModel().history.map((it) => it.kind)).toEqual(['user', 'text']);
  });

  it('a long wait is said over the chat, and no more once the live chat took over', () => {
    vi.useFakeTimers();
    try {
      const s = waiting();
      const redraw = vi.fn();
      s.subscribe(redraw);
      vi.advanceTimersByTime(LINK_LOST_MS - 1);
      expect(s.linkLost).toBeFalsy();
      vi.advanceTimersByTime(1);
      expect(s.linkLost).toBe(true);
      expect(redraw).toHaveBeenCalledTimes(1);
      const taken = waiting();
      taken.takeQueued();
      vi.advanceTimersByTime(LINK_LOST_MS * 2);
      expect(taken.linkLost).toBeFalsy();
    } finally { vi.useRealTimers(); }
  });

  it('the live chat waits for a take the microphone holds, then for its words', () => {
    const s = waiting();
    const seen: boolean[] = [];
    const off = s.watchVoice((on) => seen.push(on));
    const last = () => seen[seen.length - 1];
    expect(last()).toBe(false);
    s.holdsTake?.(true);
    expect(last()).toBe(true);
    publishPendingVoice(s, [{ id: 'b', audio: { ms: 900 }, status: 'transcribing', at: 1, retryable: true }], null);
    s.holdsTake?.(false);
    expect(last()).toBe(true);
    publishPendingVoice(s, [], null);
    expect(last()).toBe(false);
    off();
    const surface = readFileSync('dashboard/src/components/sleepy/AgentSurface.tsx', 'utf8');
    expect(surface).toMatch(/canSpawn && !mainHeld && !heldVoice\) ensureSuperSession\(mainSuperState\.session\)/);
    expect(surface).toMatch(/if \(superId === MAIN_SUPER && heldVoiceRef\.current\) return null;/);
    // A take that failed never holds the live chat back: nothing would end that wait.
    const composer = readFileSync('dashboard/src/components/sleepy/chat/Composer.tsx', 'utf8');
    expect(composer).toMatch(/const holdsTake = [^\n]*\(!session\.waits && !!voice\.audio && \(voice\.state === 'garbled' \|\| voice\.state === 'error'\)\)/);
    // A send waiting for its file's upload holds it as well, until the message is in the queue.
    expect(composer).toMatch(/const holdsTake = \(!!session\.waits && awaitingUpload\) \|\| /);
    expect(composer).toMatch(/setAwaitingUpload\(false\);\n\s+try \{ commit\(mode\); \}/);
  });

  it('what he sends is held as his bubble, never dropped', () => {
    const s = waiting();
    s.enqueue('first'); s.enqueue('second');
    const rows = outboxBubbles(s.getModel().queued, { autoDrainable: queueAutoDrainable({ status: s.status }) });
    expect(rows.map((q) => q.text)).toEqual(['first', 'second']);
    s.takeQueued(); // lets the page-wide unsent mark go for the tests after it
  });

  it('holds back a self-started reload until the live chat took it, then refuses a late send', () => {
    const s = waiting();
    s.enqueue('only copy');
    expect(hasUnsentText()).toBe(true);
    s.dispose(); // its pane left the screen: the words are still here
    expect(hasUnsentText()).toBe(true);
    const to = live();
    handOverWaiting(s, to.s);
    // A send that waited on its upload lands after the swap: its words stay in the live box.
    expect((s.enqueue as (t: string) => unknown)('late')).toBe(false);
    expect(s.getModel().queued).toEqual([]);
  });

  it('a finished child still holds nothing', () => {
    const s = createTranscriptSession('c1', box);
    s.enqueue('x');
    expect(s.getModel().queued).toEqual([]);
    expect(s.status).toBe('open');
  });
});

describe('handOverWaiting', () => {
  it('sends go into the live queue once, in order, with the mark of his own words; the draft into its box without taking focus', () => {
    const from = waiting();
    armTypedSend('first', 'first'); from.enqueue('first'); disarmTypedSend();
    from.enqueue('second');
    from.syncDraft('half a tho');
    from.openAt = { row: 'user|u1', offset: 12, landed: true };
    const to = live();
    handOverWaiting(from, to.s);
    handOverWaiting(from, to.s);
    expect(to.sent).toEqual([
      { text: 'first', own: 'first', opts: { steerWhenPossible: true, outbox: true } },
      { text: 'second', own: null, opts: { steerWhenPossible: true, outbox: true } },
    ]);
    expect(to.draft()).toBe('half a tho');
    expect(to.s.sendText).not.toHaveBeenCalled();
    expect(to.s.tookOver).toBe(true);
    expect(to.s.openAt).toEqual({ row: 'user|u1', offset: 12, landed: true });
  });

  it('another conversation (the server moved on): his words go there, the old view does not', () => {
    const from = waiting('old');
    from.enqueue('hello');
    from.openAt = { row: 'user|u1', offset: 0, landed: true };
    const to = live('new');
    handOverWaiting(from, to.s);
    expect(to.sent.map((r) => r.text)).toEqual(['hello']);
    expect(to.s.openAt ?? null).toBeNull();
  });
});

describe('keepWaitingAsDraft: no live chat takes over', () => {
  it('what he sent, then what he was typing, comes back in the box; the session lets the page go', () => {
    __resetDraftsForTests();
    const s = waiting('kept');
    s.enqueue('first'); s.enqueue('second'); s.syncDraft('half');
    keepWaitingAsDraft(s, 'v');
    expect(readDraft('v', 'kept')?.text).toBe('first\n\nsecond\n\nhalf');
    __resetDraftsForTests();
    expect(hasUnsentText()).toBe(false);
    expect((s.enqueue as (t: string) => unknown)('late')).toBe(false);
  });
  it('a chip and a quote in the box move into the draft, so the box takes it back', () => {
    __resetDraftsForTests();
    const s = waiting('chips');
    s.enqueue('sent');
    addAttachments('chips', [{ id: 'a1', kind: 'image', name: 'p.png', path: '/tmp/p.png' }]);
    setQuote('chips', 'quoted');
    keepWaitingAsDraft(s, 'v');
    expect(readDraft('v', 'chips')).toMatchObject({ text: 'sent', quote: 'quoted', chips: [{ path: '/tmp/p.png' }] });
    expect(readScratch('chips')).toMatchObject({ attachments: [], quote: null });
    __resetDraftsForTests();
  });
  it('a message still waiting for its voice words stays in the draft, after what went before it', () => {
    __resetDraftsForTests();
    const s = waiting('voice');
    s.enqueue('first');
    const chip = { id: 'v1', kind: 'voice' as const, name: 'Voice', voice: { ms: 900, state: 'transcribing' as const, saved: `vt_${'a'.repeat(32)}` } };
    publishPendingVoice(s, [{ id: 'h', audio: { ms: 0 }, status: 'transcribing', at: 1, retryable: false, held: { draft: 'with voice', chips: [chip], quote: null } }], null);
    keepWaitingAsDraft(s, 'v');
    expect(readDraft('v', 'voice')).toMatchObject({ text: 'first\n\nwith voice', chips: [{ kind: 'voice', voice: { ms: 900, saved: `vt_${'a'.repeat(32)}` } }] });
    __resetDraftsForTests();
  });
  it('the project leaving the window keeps them before its sessions go, and writes them at once', () => {
    const s = readFileSync('dashboard/src/components/sleepy/AgentSurface.tsx', 'utf8');
    expect(s).toMatch(/keepWaitingAsDraft\(held, vault\);\n\s*saveRosterRef\.current\(\);[\s\S]{0,600}sessions\.current\.forEach\(\(s\) => \{ try \{ s\.dispose/);
  });
});

describe('keepRowIds: the answer of the server never swaps the rows he is reading', () => {
  let n = 0;
  const rows = (p: string, e: HistoryEntry[]) => e.map((h) => historyChatItem(h, `${p}-${++n}`)).filter((x): x is ChatItem => !!x);
  it('a row in both keeps its drawn id; older and newer rows get their own; repeats pair from the end', () => {
    const ok = (at: number): HistoryEntry => ({ kind: 'text', text: 'ok', at });
    const drawn = rows('kept', [ok(0), ...ROWS]);
    const next = keepRowIds(drawn, rows('full', [ok(0), ok(0), ...ROWS, ok(9)]));
    expect(next.slice(1, 4).map((it) => it.id)).toEqual(drawn.map((it) => it.id));
    expect(new Set(next.map((it) => it.id)).size).toBe(5);
    expect(historyRowKey(next[2])).toBe('user|u1');
  });
});

describe('nothing moves at the swap (wiring)', () => {
  const src = (f: string) => readFileSync(`dashboard/src/components/sleepy/${f}`, 'utf8');
  it('a send that waited on the wire keeps a reader who scrolled away where he is', () => {
    expect(src('chatSession.ts')).toMatch(/waitedSend \? \{ waited: true as const \}/);
    expect(src('ChatPane.tsx')).toMatch(/if \(sent && lastOwnItem\?\.waited && !stickRef\.current\) return;/);
  });
  it('a composer measured before it is in the page opens at its height, not 8px short', () => {
    const style = (paddingBottom: string) => ({ paddingTop: '', paddingBottom, rowGap: '', gap: '', position: '' });
    const row = {} as HTMLElement;
    const body = { children: [row] } as unknown as HTMLElement;
    vi.stubGlobal('getComputedStyle', () => style(''));
    expect(measureBodyChrome(body, row, 8)).toBe(8);
    expect(measureBodyChrome(body, row)).toBe(0);
    vi.stubGlobal('getComputedStyle', () => style('8px'));
    expect(measureBodyChrome(body, row, 8)).toBe(8);
    vi.unstubAllGlobals();
  });
  it('a mode change carries what waits to be sent', () => {
    const s = src('AgentSurface.tsx');
    const i = s.indexOf('const changeChatMode');
    expect(s.slice(i, i + 3500)).toMatch(/carryQueueInto\(s as ChatSession, held, carriedQueue\)/);
  });
});
