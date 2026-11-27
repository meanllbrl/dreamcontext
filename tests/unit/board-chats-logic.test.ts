/**
 * The board chats' pure rules (task tahtada-ajanla-calisma, C4, C6, C7): the turn lifecycle
 * table, the cards, the thread and scope of a follow-up, where a card is painted, the stored form,
 * and the drain of the board's one-message queue. Fictional names throughout.
 */
import { describe, it, expect } from 'vitest';
import {
  BOARD_CHAT_MAX_BYTES, QUICK_THREAD_CHARS, addTurn, cardScope, cardThread, cardTitle, chatId, closeCard, closeDone, drainReady, dropCardItems,
  focusCard, itemBlocked, itemCard, markSuperAsked, nextTurn, openCard, placeCard, readCards, removeTurn, reviveOnLoad, settleTurn, spotOf,
  storedCard, toScreen, type BoardChat, type HeldLink, type Turn, type TurnEvent, type TurnState,
  askLabel, bottomStrip, clearOfCard, pastWall, stackPills, topStrip,
  boxInView, cardOffset, centreOn, edgePointer, pointInView, spreadPointers,
} from '../../dashboard/src/components/whiteboard/boardChatsLogic.js';
import { readCard as serverReadCard } from '../../src/lib/whiteboards/board-chats.js';
import { waitingSays } from '../../dashboard/src/components/whiteboard/boardChatsStore.js';

const turn = (id: string, state: TurnState, extra: Partial<Turn> = {}): Turn => ({
  id, ask: `ask ${id}`, state, ids: [], sel: null, area: null, scope: null, atts: [], startedAt: 1, ...extra,
});
const card = (id: string, turns: Turn[], extra: Partial<BoardChat> = {}): BoardChat => ({
  id, board: 'launch-plan', anchor: { x: 10, y: 20 }, area: null, title: 'Draw a funnel', open: true,
  model: { tool: 'claude', model: 'sonnet' }, turns, saved: 'ok', ...extra,
});

describe('the turn lifecycle (C6)', () => {
  const ev = (kind: TurnEvent['kind'], more: Record<string, unknown> = {}) => ({ kind, ...more }) as TurnEvent;

  it('starting: the tick marks it closing; a refusal removes it and frees once; acceptance runs it (and stops it at once when closing)', () => {
    expect(nextTurn({ state: 'starting' }, ev('tick'))).toEqual({ state: 'starting', closing: true, release: false, stop: false, close: false, says: 'stopping' });
    expect(nextTurn({ state: 'starting' }, ev('refused'))).toMatchObject({ state: 'removed', release: true, close: false });
    expect(nextTurn({ state: 'starting', closing: true }, ev('refused'))).toMatchObject({ state: 'removed', release: true, close: true });
    expect(nextTurn({ state: 'starting' }, ev('accepted', { job: 'j1' }))).toMatchObject({ state: 'running', release: false, stop: false });
    expect(nextTurn({ state: 'starting', closing: true }, ev('accepted', { job: 'j1' }))).toMatchObject({ state: 'running', closing: true, release: false, stop: true, says: 'stopping' });
    for (const k of ['stop', 'ended', 'applying', 'gone', 'stopFailed'] as const) {
      expect(nextTurn({ state: 'starting' }, ev(k, { outcome: 'done' })).release, k).toBe(false);
    }
  });

  it('running: tick and Stop stop it; its end frees once; a tick-closed card closes unless an edit landed', () => {
    expect(nextTurn({ state: 'running' }, ev('tick'))).toMatchObject({ closing: true, stop: true, release: false, says: 'stopping' });
    expect(nextTurn({ state: 'running' }, ev('stop'))).toMatchObject({ closing: false, stop: true, release: false, says: 'stopping' });
    for (const outcome of ['done', 'failed', 'stopped'] as const) {
      expect(nextTurn({ state: 'running' }, ev('ended', { outcome }))).toEqual({ state: outcome, closing: false, release: true, stop: false, close: false, says: null });
    }
    expect(nextTurn({ state: 'running', closing: true }, ev('ended', { outcome: 'stopped' }))).toMatchObject({ release: true, close: true });
    expect(nextTurn({ state: 'running', closing: true }, ev('ended', { outcome: 'failed' }))).toMatchObject({ release: true, close: true });
    // An edit already landing keeps the card open with its Undo.
    expect(nextTurn({ state: 'running', closing: true }, ev('applying'))).toMatchObject({ state: 'running', closing: false, release: false, close: false });
    expect(nextTurn({ state: 'running', closing: true }, ev('ended', { outcome: 'done' }))).toMatchObject({ release: true, close: false });
    // A 404: Result unknown, never silent; a stop that fails frees nothing and says so.
    expect(nextTurn({ state: 'running' }, ev('gone'))).toMatchObject({ state: 'unknown', release: true, close: false });
    expect(nextTurn({ state: 'running', closing: true }, ev('gone'))).toMatchObject({ state: 'unknown', release: true, close: true });
    expect(nextTurn({ state: 'running', closing: true }, ev('stopFailed'))).toMatchObject({ state: 'running', closing: false, release: false, says: 'couldNotStop' });
  });

  it('a later event on a finished turn answers release: false; its tick closes the card', () => {
    for (const state of ['done', 'failed', 'stopped', 'unknown'] as const) {
      for (const k of ['stop', 'ended', 'applying', 'gone', 'stopFailed', 'refused', 'accepted', 'attach', 'editorGone'] as const) {
        const step = nextTurn({ state }, ev(k, { outcome: 'done', job: 'j' }));
        expect(step.release, `${state}/${k}`).toBe(false);
        expect(step.state).toBe(state);
        expect(step.close).toBe(false);
      }
      expect(nextTurn({ state }, ev('tick'))).toMatchObject({ close: true, release: false });
    }
  });

  it('the editor going and an attach change nothing; a refused write says Not saved', () => {
    for (const state of ['starting', 'running', 'done'] as const) {
      expect(nextTurn({ state }, ev('editorGone'))).toEqual({ state, closing: false, release: false, stop: false, close: false, says: null });
      expect(nextTurn({ state }, ev('attach')).release).toBe(false);
      expect(nextTurn({ state }, ev('writeRefused'))).toMatchObject({ state, release: false, says: 'notSaved' });
    }
  });

  it('every path out of starting/running releases exactly once', () => {
    const paths: TurnEvent['kind'][][] = [
      ['refused'], ['accepted', 'ended'], ['accepted', 'gone'], ['accepted', 'stop', 'ended'], ['accepted', 'tick', 'ended'],
      ['tick', 'accepted', 'ended'], ['tick', 'refused'], ['accepted', 'stop', 'stopFailed', 'gone'], ['accepted', 'tick', 'applying', 'ended'],
    ];
    for (const path of paths) {
      let t: { state: TurnState; closing?: boolean } = { state: 'starting' };
      let releases = 0;
      for (const k of [...path, 'ended', 'gone', 'tick'] as TurnEvent['kind'][]) {
        const step = nextTurn(t, ev(k, { outcome: 'stopped', job: 'j' }));
        if (step.release) releases += 1;
        if (step.state === 'removed') break;
        t = { state: step.state, closing: step.closing };
      }
      expect(releases, path.join(' → ')).toBe(1);
    }
  });
});

describe('the cards (C4)', () => {
  it('one card open per board: a new card folds the open one into its pill; other boards untouched', () => {
    const other = card('c_other', [turn('t0', 'done')], { board: 'roadmap' });
    const a = card('c_a', [turn('t1', 'done')]);
    const { open: _o, saved: _s, ...b } = card('c_b', [turn('t2', 'starting')]);
    const next = openCard([other, a], b);
    expect(next.find((c) => c.id === 'c_a')?.open).toBe(false);
    expect(next.find((c) => c.id === 'c_b')).toMatchObject({ open: true, saved: 'ok' });
    expect(next.find((c) => c.id === 'c_other')?.open).toBe(true);
    // Focus opens one and folds the rest of its board; a follow-up focuses its card.
    const focused = focusCard(next, 'c_a');
    expect(focused.find((c) => c.id === 'c_a')?.open).toBe(true);
    expect(focused.find((c) => c.id === 'c_b')?.open).toBe(false);
    const added = addTurn(next, 'c_a', turn('t3', 'starting'));
    expect(added.find((c) => c.id === 'c_a')).toMatchObject({ open: true });
    expect(added.find((c) => c.id === 'c_a')?.turns.map((x) => x.id)).toEqual(['t1', 't3']);
    expect(addTurn(next, 'c_gone', turn('t4', 'starting'))).toEqual(next);
  });

  it('a refused first turn takes its card with it; a closed card never comes back from a late settle', () => {
    const cs = [card('c_a', [turn('t1', 'starting')]), card('c_b', [turn('t2', 'done'), turn('t3', 'starting')])];
    expect(removeTurn(cs, 't1').map((c) => c.id)).toEqual(['c_b']);
    expect(removeTurn(cs, 't3').find((c) => c.id === 'c_b')?.turns.map((t) => t.id)).toEqual(['t2']);
    const closed = closeCard(cs, 'c_a');
    expect(settleTurn(closed, 't1', { state: 'done' })).toEqual(closed);
    expect(markSuperAsked(cs, 't2').find((c) => c.id === 'c_b')?.turns[0].superAsked).toBe(true);
  });

  it('Close done closes every finished card of this board with no queued item', () => {
    const cs = [
      card('c_done', [turn('t1', 'done')]),
      card('c_run', [turn('t2', 'running')]),
      card('c_queued', [turn('t3', 'failed')]),
      card('c_asked', [turn('t4', 'done')]),
      card('c_else', [turn('t5', 'done')], { board: 'roadmap' }),
    ];
    const held: HeldLink[] = [{ cardId: 'c_queued' }, { turnOf: 't4' }];
    expect(closeDone(cs, 'launch-plan', held)).toEqual(['c_done']);
  });

  it('a title is the first line of the ask, without element refs, shortened', () => {
    expect(cardTitle('[Board element a1 "Step"] \n  Draw a three step funnel\nmore')).toBe('Draw a three step funnel');
    const long = cardTitle('x'.repeat(200));
    expect(long.length).toBe(60);
    expect(long.endsWith('…')).toBe(true);
  });

  it('ids the server takes', () => {
    expect(chatId('c')).toMatch(/^c_[a-z0-9]{16}$/);
    expect(chatId('t', () => 0)).toBe('t_aaaaaaaaaaaaaaaa');
  });
});

describe('a follow-up (C1, C4)', () => {
  it('its thread: finished turns oldest first, the newest kept within the character bound', () => {
    const c = card('c_a', [
      turn('t1', 'done', { ask: 'a'.repeat(3000), reply: 'r'.repeat(1000) }),
      turn('t2', 'failed', { ask: 'second', reply: 'it failed' }),
      turn('t3', 'done', { ask: 'b'.repeat(2000), reply: 'ok' }),
      turn('t4', 'running', { ask: 'live' }),
    ]);
    const thread = cardThread(c);
    expect(thread.map((x) => x.ask)).toEqual(['second', 'b'.repeat(2000)]);
    const chars = thread.reduce((n, x) => n + x.ask.length + x.reply.length, 0);
    expect(chars).toBeLessThanOrEqual(QUICK_THREAD_CHARS);
    expect(cardThread(card('c_b', [turn('t1', 'stopped')]))).toEqual([{ ask: 'ask t1', reply: '' }]);
  });

  it('its scope: what the card made that still exists, newest turn first, never twice', () => {
    const c = card('c_a', [turn('t1', 'done', { ids: ['a', 'b', 'gone'] }), turn('t2', 'done', { ids: ['c', 'a'] })]);
    expect(cardScope(c, (id) => id !== 'gone')).toEqual(['c', 'a', 'b']);
  });
});

describe('where a card is painted (C4, criterion 4)', () => {
  it('grows out of the area corner, else the selection, else what was added, else the view centre', () => {
    const centre = { x: 5, y: 6 };
    expect(spotOf([10, 20, 100, 50], [0, 0, 1, 1], null, centre)).toEqual({ x: 110, y: 20 });
    expect(spotOf(null, [0, 0, 30, 40], null, centre)).toEqual({ x: 30, y: 0 });
    expect(spotOf(null, null, [1, 2, 3, 4], centre)).toEqual({ x: 4, y: 2 });
    expect(spotOf(null, null, null, centre)).toEqual(centre);
  });

  it('pinned to its spot through pan and zoom; its size never changes with zoom; held inside the canvas', () => {
    const spot = { x: 100, y: 100 };
    const size = { width: 360, height: 240 };
    const canvas = { width: 1200, height: 800 };
    for (const zoom of [0.5, 1, 2]) {
      const p = toScreen(spot, { scrollX: 50, scrollY: -20, zoom });
      expect(p).toEqual({ x: (100 + 50) * zoom, y: (100 - 20) * zoom });
      const box = placeCard(p, size, canvas);
      expect(box.left).toBeGreaterThanOrEqual(12);
      expect(box.left + size.width).toBeLessThanOrEqual(canvas.width - 12);
      expect(box.top + size.height).toBeLessThanOrEqual(canvas.height - 12);
    }
    // Right of its spot; flipped left at the right edge.
    expect(placeCard({ x: 200, y: 300 }, size, canvas).left).toBe(212);
    expect(placeCard({ x: 1000, y: 300 }, size, canvas).left).toBe(1000 - 12 - 360);
    // The properties panel's wall: the card goes right of it when it fits there, else ignores it.
    expect(placeCard({ x: 100, y: 300 }, size, { ...canvas, left: 220 }).left).toBe(220);
    expect(placeCard({ x: 100, y: 300 }, size, { width: 390, height: 800, left: 220 }).left).toBe(12);
  });
});

describe('the stored form (C5)', () => {
  it('reads back what it wrote; a malformed entry is dropped, never a throw', () => {
    const c = card('c_a', [turn('t1', 'done', { reply: 'Drawn', note: 'done', editId: 'e1', ids: ['a'], area: [1, 2, 3, 4] })]);
    const back = readCards([storedCard(c), { id: 'bad' }, null, 'x', { ...storedCard(c), id: 'c_b', turns: [{ id: 1 }] }]);
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ id: 'c_a', saved: 'ok', turns: [{ id: 't1', state: 'done', reply: 'Drawn', note: 'done', editId: 'e1', ids: ['a'], area: [1, 2, 3, 4] }] });
    expect(readCards('nope')).toEqual([]);
  });

  it('a turn stored mid-start shows as Result unknown on load', () => {
    const c = card('c_a', [turn('t1', 'starting')]);
    expect(reviveOnLoad(c).turns[0].state).toBe('unknown');
    expect(readCards([storedCard(c)])[0].turns[0].state).toBe('unknown');
    const running = card('c_b', [turn('t2', 'running', { job: 'j1' })]);
    expect(readCards([storedCard(running)])[0].turns[0]).toMatchObject({ state: 'running', job: 'j1' });
  });

  it('a long card stays within the bound, its oldest finished turns going first, the newest whole', () => {
    const turns = Array.from({ length: 40 }, (_, i) => turn(`t${i}`, 'done', { ask: 'q'.repeat(2500), reply: 'r'.repeat(1000) }));
    turns.push(turn('t_live', 'running', { job: 'j9', ask: 'now' }));
    const out = storedCard(card('c_a', turns)) as { turns: Array<{ id: string; job?: string }> };
    expect(new TextEncoder().encode(JSON.stringify(out)).length).toBeLessThanOrEqual(BOARD_CHAT_MAX_BYTES);
    expect(out.turns[out.turns.length - 1]).toMatchObject({ id: 't_live', job: 'j9' });
    expect(out.turns[0].id).not.toBe('t0');
    // A 12-turn card is kept whole.
    const twelve = Array.from({ length: 12 }, (_, i) => turn(`t${i}`, 'done', { reply: 'ok' }));
    expect((storedCard(card('c_b', twelve)) as { turns: unknown[] }).turns).toHaveLength(12);
  });

  it('never stores an attachment preview, only its pointer', () => {
    const t = turn('t1', 'done', { atts: [{ id: 'a1', kind: 'image', name: 'shot.png', path: '/tmp/shot.png', preview: 'data:image/png;base64,AAAA' } as never] });
    const out = storedCard(card('c_a', [t])) as { turns: Array<{ atts: unknown[] }> };
    expect(out.turns[0].atts).toEqual([{ id: 'a1', kind: 'image', name: 'shot.png', path: '/tmp/shot.png' }]);
  });

  // Review r1: the client's stored form never carries what the server's readCard refuses, so a
  // card's writes are never refused for good.
  it('the server takes every stored card: at most 6 sent attachments and 200 turns', () => {
    const att = (i: number, extra: Record<string, unknown> = {}) => ({ id: `a${i}`, kind: 'image', name: `p${i}.png`, path: `/tmp/p${i}.png`, ...extra }) as never;
    const atts = [...Array.from({ length: 7 }, (_, i) => att(i)), att(8, { failed: true }), att(9, { uploading: true, path: undefined })];
    const many = storedCard(card('c_a', [turn('t1', 'done', { atts })])) as { turns: Array<{ atts: Array<{ id: string }> }> };
    expect(many.turns[0].atts.map((a) => a.id)).toEqual(['a0', 'a1', 'a2', 'a3', 'a4', 'a5']);
    expect(serverReadCard(many)).not.toBeNull();
    const long = Array.from({ length: 230 }, (_, i) => turn(`t${i}`, 'done', { reply: 'ok' }));
    const out = storedCard(card('c_b', long)) as { turns: Array<{ id: string }> };
    expect(out.turns).toHaveLength(200);
    expect(out.turns[out.turns.length - 1].id).toBe('t229');
    expect(serverReadCard(out)).not.toBeNull();
  });

  it('an ask reads as the owner wrote it: element refs as their labels', () => {
    expect(askLabel('[Board element r_abc on launch-plan: rectangle "Hero"] make it blue')).toBe('[Hero] make it blue');
    expect(askLabel('plain words')).toBe('plain words');
  });
});

describe('the board queue (C7)', () => {
  const cs = [
    card('c_run', [turn('t1', 'done'), turn('t2', 'running')]),
    card('c_idle', [turn('t3', 'done')]),
  ];

  // Intent changed (owner 27 Nov, "yeni bir session değil mi her mesaj?"): Quick items never wait
  // for the slot; the Super's do, one at a time.
  it('every Quick item starts at once; a Super item only with the Super free, one at a time', () => {
    const held = [
      { id: 1, mode: 'super' as const }, { id: 2, mode: 'quick' as const }, { id: 3, mode: 'super' as const }, { id: 4, mode: 'quick' as const },
    ];
    expect(drainReady(held, false, cs).start.map((h) => h.id)).toEqual([2, 4]);
    expect(drainReady(held, true, cs).start.map((h) => h.id)).toEqual([1, 2, 4]);
  });

  it('a follow-up waits while its card runs; a card\'s follow-ups go one at a time, in order', () => {
    const held = [
      { id: 1, mode: 'quick' as const, cardId: 'c_run' }, { id: 2, mode: 'quick' as const, cardId: 'c_idle' },
      { id: 3, mode: 'quick' as const, cardId: 'c_idle' }, { id: 4, mode: 'quick' as const },
    ];
    expect(drainReady(held, true, cs).start.map((h) => h.id)).toEqual([2, 4]);
  });

  it('a closed card\'s items are dropped and never start', () => {
    const held = [{ id: 1, mode: 'quick' as const, cardId: 'c_closed' }, { id: 2, mode: 'super' as const, turnOf: 't_closed' }, { id: 3, mode: 'quick' as const }];
    const { start, drop } = drainReady(held, true, cs);
    expect(drop.map((h) => h.id)).toEqual([1, 2]);
    expect(start.map((h) => h.id)).toEqual([3]);
    // Even with the Super busy, the drop is known (the queue row loses them at once).
    expect(drainReady(held, false, cs).drop.map((h) => h.id)).toEqual([1, 2]);
  });

  it('closing a card removes its follow-ups and its Ask Super; Send now\'s rule', () => {
    const held = [{ id: 1, cardId: 'c_idle' }, { id: 2, turnOf: 't3' }, { id: 3 }, { id: 4, cardId: 'c_run' }];
    expect(dropCardItems(held, 'c_idle', cs).map((h) => h.id)).toEqual([3, 4]);
    expect(itemCard({ turnOf: 't2' }, cs)).toBe('c_run');
    expect(itemCard({}, cs)).toBeNull();
    expect(itemBlocked({ cardId: 'c_run' }, cs)).toBe('running');
    expect(itemBlocked({ cardId: 'c_idle' }, cs)).toBeNull();
    expect(itemBlocked({ cardId: 'c_closed' }, cs)).toBe('closed');
    expect(itemBlocked({}, cs)).toBeNull();
  });
});

// Review r2 (redesign): the bottom strip is measured in one place, nothing open crosses it.
describe('the bottom strip', () => {
  const layer = { top: 60, height: 784 }; // a 390x844 phone under a 60px header
  const box = { top: 700 };
  const pill = { top: 640, bottom: 680, left: 138, right: 370 };
  const bar = { top: 660, bottom: 696, left: 30, right: 360 };
  const meets = (a: { top: number; bottom: number; left: number; right: number }, b: typeof a) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  it('the bar rises above the pill, and the floor sits above the bar, the pill and the box', () => {
    const { floor, barLift } = bottomStrip({ layer, box, pill, bars: [bar], gap: 8, minFloor: 32 });
    const lifted = { ...bar, top: bar.top - barLift, bottom: bar.bottom - barLift };
    expect(meets(lifted, pill)).toBe(false);
    const floorY = layer.top + floor;
    expect(floorY).toBeLessThanOrEqual(lifted.top);
    expect(floorY).toBeLessThanOrEqual(pill.top);
    expect(floorY).toBeLessThanOrEqual(box.top);
    // A card placed in {width, floor} never reaches the strip.
    const pos = placeCard({ x: 200, y: 700 }, { width: 340, height: 300 }, { width: 390, height: floor });
    expect(layer.top + pos.top + 300).toBeLessThanOrEqual(lifted.top);
  });
  it('with nothing at the bottom the floor is the canvas', () => {
    expect(bottomStrip({ layer, box: null, pill: null, bars: [], gap: 8, minFloor: 32 })).toEqual({ floor: 784, barLift: 0 });
  });
  it('pills under the floor step up from it, none on another', () => {
    const tops = stackPills([{ id: 'a', left: 10, top: 760, width: 220 }, { id: 'b', left: 20, top: 770, width: 220 }, { id: 'c', left: 10, top: 100, width: 220 }], 32, 500);
    expect(tops.get('a')! + 32).toBeLessThanOrEqual(500);
    expect(tops.get('b')! + 32).toBeLessThanOrEqual(500);
    expect(Math.abs(tops.get('a')! - tops.get('b')!)).toBeGreaterThanOrEqual(32);
    expect(tops.get('c')).toBe(100);
  });
});

describe('the top strip', () => {
  const layer = { top: 57, height: 787 };
  it('the ceiling is the lowest top bar plus the gap; a bar in the lower half is not a top strip', () => {
    const bars = [
      { top: 65, bottom: 108, left: 10, right: 380 },
      { top: 115, bottom: 150, left: 20, right: 320 },
      { top: 600, bottom: 640, left: 0, right: 390 },
    ];
    expect(topStrip({ layer, bars, gap: 8 })).toBe(150 - 57 + 8);
    expect(topStrip({ layer, bars: [], gap: 8 })).toBe(0);
    expect(topStrip({ layer, bars: [{ top: 0, bottom: 0, left: 0, right: 0 }], gap: 8 })).toBe(0);
  });
  it('a card never goes above the ceiling, even when its spot does or it is too tall', () => {
    const area = { width: 390, height: 560, top: 101 };
    expect(placeCard({ x: 120, y: 60 }, { width: 340, height: 260 }, area).top).toBe(101);
    expect(placeCard({ x: 120, y: 60 }, { width: 340, height: 900 }, area).top).toBe(101);
    expect(placeCard({ x: 120, y: 300 }, { width: 340, height: 200 }, area).top).toBe(288);
    expect(placeCard({ x: 120, y: 60 }, { width: 340, height: 260 }, { width: 390, height: 560 }).top).toBe(48);
  });
});

describe('pills clear of the open card', () => {
  const card = { left: 20, top: 150, right: 360, bottom: 450 };
  const pill = (id: string, left: number) => ({ id, left, width: 220 });

  it('a pill the card covers moves just below it', () => {
    const tops = clearOfCard([pill('a', 30)], new Map([['a', 160]]), card, 32, { floor: 600, ceiling: 100 });
    expect(tops.get('a')).toBe(456);
  });

  it('no room below: it goes just above the card, under no ceiling', () => {
    const tops = clearOfCard([pill('a', 30)], new Map([['a', 160]]), card, 32, { floor: 470, ceiling: 100 });
    expect(tops.get('a')).toBe(112);
  });

  it('two covered pills never overlap each other nor the card; a pill clear of it keeps its place', () => {
    const tops = clearOfCard([pill('a', 30), pill('b', 40), pill('c', 600)], new Map([['a', 160], ['b', 200], ['c', 170]]), card, 32, { floor: 700, ceiling: 100 });
    const a = tops.get('a') as number; const b = tops.get('b') as number;
    expect(a).toBeGreaterThanOrEqual(456);
    expect(Math.abs(a - b)).toBeGreaterThanOrEqual(38);
    expect(tops.get('c')).toBe(170);
  });

  it('no open card: the tops are unchanged', () => {
    const tops = clearOfCard([pill('a', 30)], new Map([['a', 160]]), null, 32, { floor: 600, ceiling: 100 });
    expect(tops.get('a')).toBe(160);
  });
});

describe('the left wall (properties panel)', () => {
  it('a pill or card left of the wall moves right of it when it fits; a narrow view keeps it', () => {
    expect(pastWall(100, 220, 240, 1200)).toBe(240);
    expect(pastWall(300, 220, 240, 1200)).toBe(300);
    expect(pastWall(100, 220, 240, 390)).toBe(100);
    expect(pastWall(100, 220, 0, 1200)).toBe(100);
  });
});

// Owner 27 Nov: "benim görüşümde değilse benim görüşüme zorla girmesin olduğu yerde beni beklesin".
describe('a card waits at its spot', () => {
  const vp = { left: 0, top: 40, right: 1000, bottom: 700 };
  const size = { width: 340, height: 300 };

  it('its place is chosen once (today\'s placement) and then only moves with the board', () => {
    const spot = { x: 200, y: 200 };
    const off = cardOffset(spot, size, vp);
    const first = placeCard(spot, size, { width: vp.right, height: vp.bottom, top: vp.top, left: vp.left });
    expect({ left: spot.x + off.dx, top: spot.y + off.dy }).toEqual(first);
    // Panned so the spot sits at the very edge: the card is NOT pulled back into view.
    const panned = { x: 990, y: 690 };
    const box = { left: panned.x + off.dx, top: panned.y + off.dy, right: panned.x + off.dx + size.width, bottom: panned.y + off.dy + size.height };
    expect(box.left).toBe(990 + 12);
    expect(boxInView(box, vp)).toBe(false);
    expect(boxInView({ left: 900, top: 100, right: 1240, bottom: 400 }, vp)).toBe(true);
  });

  it('out of view it is an edge pointer toward it, kept inside the view', () => {
    const ptr = { width: 180, height: 28 };
    const right = edgePointer({ x: 3000, y: 370 }, vp, ptr);
    expect(right.angle).toBe(0);
    expect(right.left).toBe(1000 - 8 - 180);
    const up = edgePointer({ x: 500, y: -900 }, vp, ptr);
    expect(up.angle).toBe(-90);
    expect(up.top).toBe(40 + 8);
    const corner = edgePointer({ x: -5000, y: 5000 }, vp, ptr);
    // Bottom-left: on the bottom edge, along the line toward it, inside the view.
    expect(corner.top).toBe(700 - 8 - 28);
    expect(corner.left).toBeGreaterThanOrEqual(8);
    expect(corner.left).toBeLessThan(500);
    expect(corner.angle).toBeGreaterThan(90);
    expect(pointInView({ x: 500, y: 300 }, vp)).toBe(true);
    expect(pointInView({ x: 500, y: 30 }, vp)).toBe(false);
  });

  it('pointers never cover each other', () => {
    const size2 = { width: 180, height: 28 };
    const out = spreadPointers([{ id: 'a', left: 812, top: 356 }, { id: 'b', left: 812, top: 356 }, { id: 'c', left: 812, top: 360 }], size2, vp);
    for (const p of out) for (const q of out) if (p !== q) expect(Math.abs(p.top - q.top) >= 28 || Math.abs(p.left - q.left) >= 180).toBe(true);
  });

  it('going there centres the spot', () => {
    const s = centreOn({ x: 400, y: 300 }, { width: 1000, height: 800 }, 2);
    expect(toScreen({ x: 400, y: 300 }, { ...s, zoom: 2 })).toEqual({ x: 500, y: 400 });
  });
});

describe('a job the server holds back says why on its card', () => {
  it('queued with a reason shows it; running takes it away; another word is never replaced', () => {
    expect(waitingSays({ state: 'queued', startedAt: '', waiting: 'same' }, null)).toBe('waitSame');
    expect(waitingSays({ state: 'queued', startedAt: '', waiting: 'capacity' }, 'waitSame')).toBe('waitCapacity');
    expect(waitingSays({ state: 'running', startedAt: '' }, 'waitSame')).toBeNull();
    expect(waitingSays({ state: 'queued', startedAt: '', waiting: 'same' }, 'stopping')).toBe('stopping');
    expect(waitingSays({ state: 'queued', startedAt: '' }, null)).toBeNull();
  });
});
