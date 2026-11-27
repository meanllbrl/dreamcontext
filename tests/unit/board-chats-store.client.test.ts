/**
 * The board chats' client store (task tahtada-ajanla-calisma, C5, C6): it owns every turn's job,
 * so a turn settles whether or not an editor is open, its `settled` resolves exactly once (the
 * runner's one release), and every card change is written to the server. A fake api and a fake
 * clock throughout; fictional names.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { RequestError } from '../../dashboard/src/api/client.js';
import {
  hydrateBoardChats, readBoardChatsSnapshot, refuseTurn, resetBoardChats, settled, startTurn, stopTurn, storeAddTurn, storeOpenCard, tickCard,
  follow,
} from '../../dashboard/src/components/whiteboard/boardChatsStore.js';
import type { Turn } from '../../dashboard/src/components/whiteboard/boardChatsLogic.js';

const VAULT = 'vault-test';
const BOARD = 'launch-plan';
const tick = () => new Promise<void>((r) => setImmediate(r));
const flush = async (n = 20) => { for (let i = 0; i < n; i += 1) await tick(); };

interface Fake {
  calls: Array<{ m: string; path: string; body?: unknown }>;
  jobs: Map<string, { state: string; reads: number; view?: Record<string, unknown> }>;
  stopAnswer: 'stopped' | 'done' | 404 | 500;
  getCards: unknown;
  failGet: boolean;
  putStatus: number | null;
  dropped: string[];
  postStatus: number | null;
  /** Clock: every wait() advances it. */
  now: number;
}

function fakeApi(f: Fake) {
  const fail = (status: number) => Promise.reject(new RequestError('no', status, status === 413 ? 'scope_too_big' : 'x'));
  return {
    get: async <T>(path: string): Promise<T> => {
      f.calls.push({ m: 'GET', path });
      if (path === '/board-chats') return f.failGet ? fail(500) as Promise<T> : ({ cards: f.getCards } as T);
      const job = path.split('/').pop() as string;
      const j = f.jobs.get(job);
      if (!j) return fail(404) as Promise<T>;
      j.reads += 1;
      return ({ state: j.state, startedAt: 'x', ...(j.view ?? {}) } as T);
    },
    post: async <T>(path: string, body?: unknown): Promise<T> => {
      f.calls.push({ m: 'POST', path, body });
      if (path.endsWith('/stop')) {
        const job = path.split('/').slice(-2)[0];
        if (f.stopAnswer === 404 || f.stopAnswer === 500) return fail(f.stopAnswer) as Promise<T>;
        const j = f.jobs.get(job);
        if (j && f.stopAnswer === 'stopped') j.state = 'stopped';
        return ({ state: f.stopAnswer === 'done' ? 'done' : 'stopped', startedAt: 'x' } as T);
      }
      if (f.postStatus) return fail(f.postStatus) as Promise<T>;
      const id = `job${f.jobs.size + 1}`;
      f.jobs.set(id, { state: 'running', reads: 0 });
      return ({ job: id } as T);
    },
    put: async <T>(path: string, body?: unknown): Promise<T> => {
      f.calls.push({ m: 'PUT', path, body });
      if (f.putStatus) return fail(f.putStatus) as Promise<T>;
      return ({ dropped: f.dropped } as T);
    },
    del: async <T>(path: string): Promise<T> => { f.calls.push({ m: 'DELETE', path }); return ({} as T); },
  };
}

const newTurn = (id: string): Turn => ({ id, ask: 'Draw a funnel', state: 'starting', ids: [], sel: null, area: null, scope: null, atts: [], startedAt: 1 });
const body = { text: 'Draw a funnel', scope: null, area: null, attachments: [], tool: 'claude', model: 'sonnet' } as never;

let f: Fake;
let api: ReturnType<typeof fakeApi>;
/** Resolves when told; counts settles per turn. */
const settles = new Map<string, number>();
const watch = (turnId: string) => { void settled(VAULT, turnId).then(() => settles.set(turnId, (settles.get(turnId) ?? 0) + 1)); };

// Every job a test left running goes (404), so its follower ends before the next test.
afterEach(async () => { f.jobs.clear(); f.stopAnswer = 404; await flush(10); });

beforeEach(async () => {
  f = { calls: [], jobs: new Map(), stopAnswer: 'stopped', getCards: [], failGet: false, putStatus: null, dropped: [], postStatus: null, now: 0 };
  api = fakeApi(f);
  settles.clear();
  resetBoardChats(VAULT, { wait: async (ms) => { f.now += ms; await tick(); } });
  await hydrateBoardChats(VAULT, api as never);
});

const open = (cardId: string, turnId: string) => storeOpenCard(VAULT, { id: cardId, board: BOARD, anchor: { x: 0, y: 0 }, area: null, title: 'Draw', model: { tool: 'claude', model: 'sonnet' }, turns: [newTurn(turnId)] });
const cards = () => readBoardChatsSnapshot(VAULT).cards;

describe('a turn settles with no editor open (criterion 6)', () => {
  it('the job lands more than 10 minutes later: the card is done with its Undo, never unknown; settled resolves once', async () => {
    open('c_a', 't_a');
    watch('t_a');
    const started = startTurn(VAULT, BOARD, 't_a', body);
    // The editor is gone: nothing here holds the turn but the store.
    await started;
    await flush();
    expect(cards()[0].turns[0]).toMatchObject({ state: 'running', job: 'job1' });
    f.jobs.get('job1')!.view = { reply: 'Drew the funnel', edit: { id: 'e1', added: 3, changed: 0, skipped: [] }, elements: [{ id: 'el1' }] };
    // Keep polling past ten minutes.
    while (f.now < 11 * 60_000) await flush(2);
    f.jobs.get('job1')!.state = 'done';
    await flush(40);
    expect(cards()[0].turns[0]).toMatchObject({ state: 'done', editId: 'e1', note: 'done', ids: ['el1'] });
    expect(settles.get('t_a')).toBe(1);
    // Written to the server as the whole card.
    const lastPut = f.calls.filter((c) => c.m === 'PUT').pop();
    expect(lastPut?.path).toBe('/board-chats/c_a');
    expect((lastPut?.body as { card: { turns: Array<{ state: string }> } }).card.turns[0].state).toBe('done');
  });

  it('two follows of one turn make one follower', async () => {
    open('c_a', 't_a');
    await startTurn(VAULT, BOARD, 't_a', body);
    void follow(VAULT, 't_a');
    void follow(VAULT, 't_a');
    await flush(10);
    const before = f.jobs.get('job1')!.reads;
    await flush(10);
    // One poll per wait (one macrotask each): a second follower would double the reads.
    expect(f.jobs.get('job1')!.reads - before).toBeLessThanOrEqual(11);
  });
});

describe('every end frees the slot exactly once (C6, C7)', () => {
  it('Stop on a running turn: stopped, settled once, the card stays', async () => {
    open('c_a', 't_a');
    watch('t_a');
    await startTurn(VAULT, BOARD, 't_a', body);
    stopTurn(VAULT, 't_a');
    await flush(40);
    expect(cards()[0].turns[0].state).toBe('stopped');
    expect(settles.get('t_a')).toBe(1);
  });

  it('✓ on a running turn: stopped and the card closes (DELETE), settled once', async () => {
    open('c_a', 't_a');
    watch('t_a');
    await startTurn(VAULT, BOARD, 't_a', body);
    tickCard(VAULT, 'c_a');
    await flush(40);
    expect(cards()).toHaveLength(0);
    expect(f.calls.some((c) => c.m === 'DELETE' && c.path === '/board-chats/c_a')).toBe(true);
    expect(settles.get('t_a')).toBe(1);
  });

  it('✓ on a starting turn whose POST is then accepted: the job is stopped at once', async () => {
    open('c_a', 't_a');
    watch('t_a');
    tickCard(VAULT, 'c_a');
    expect(cards()[0].turns[0]).toMatchObject({ state: 'starting', closing: true });
    await startTurn(VAULT, BOARD, 't_a', body);
    await flush(40);
    expect(f.calls.some((c) => c.m === 'POST' && c.path.endsWith('/job1/stop'))).toBe(true);
    expect(cards()).toHaveLength(0);
    expect(settles.get('t_a')).toBe(1);
  });

  it('a refused POST removes the turn (and a card left with none) and settles once', async () => {
    f.postStatus = 429;
    open('c_a', 't_a');
    watch('t_a');
    const r = await startTurn(VAULT, BOARD, 't_a', body);
    await flush();
    expect(r).toMatchObject({ ok: false, status: 429 });
    expect(cards()).toHaveLength(0);
    expect(settles.get('t_a')).toBe(1);
  });

  it('a refusal before the POST (a deleted save, a too-big scope) on a follow-up keeps the card', async () => {
    open('c_a', 't_a');
    refuseTurn(VAULT, 't_a');
    expect(cards()).toHaveLength(0);
    open('c_b', 't_b');
    await startTurn(VAULT, BOARD, 't_b', body);
    f.jobs.get('job1')!.state = 'done';
    await flush(40);
    expect(storeAddTurn(VAULT, 'c_b', newTurn('t_c'))).toBe(true);
    watch('t_c');
    refuseTurn(VAULT, 't_c');
    await flush();
    expect(cards()[0].turns.map((t) => t.id)).toEqual(['t_b']);
    expect(settles.get('t_c')).toBe(1);
  });

  it('a stop that fails frees nothing and says so; the later 404 frees once as Result unknown', async () => {
    f.stopAnswer = 500;
    open('c_a', 't_a');
    watch('t_a');
    await startTurn(VAULT, BOARD, 't_a', body);
    stopTurn(VAULT, 't_a');
    await flush(10);
    expect(readBoardChatsSnapshot(VAULT).says.c_a).toBe('couldNotStop');
    expect(settles.get('t_a')).toBeUndefined();
    f.jobs.delete('job1');
    await flush(40);
    expect(cards()[0].turns[0].state).toBe('unknown');
    expect(settles.get('t_a')).toBe(1);
  });

  it('a stop answered "done" while applying keeps following to the real done, the card open with Undo', async () => {
    f.stopAnswer = 'done';
    open('c_a', 't_a');
    watch('t_a');
    await startTurn(VAULT, BOARD, 't_a', body);
    tickCard(VAULT, 'c_a');
    await flush(10);
    expect(settles.get('t_a')).toBeUndefined();
    const j = f.jobs.get('job1')!;
    j.view = { reply: 'Drawn', edit: { id: 'e1', added: 1, changed: 0, skipped: [] }, elements: [{ id: 'el1' }] };
    j.state = 'done';
    await flush(40);
    expect(cards()[0]).toMatchObject({ id: 'c_a' });
    expect(cards()[0].turns[0]).toMatchObject({ state: 'done', editId: 'e1' });
    expect(settles.get('t_a')).toBe(1);
  });
});

describe('the server copy (C5)', () => {
  it('a failed GET leaves the store unread and says so; the next hydrate reads again', async () => {
    resetBoardChats(VAULT);
    const gets = () => f.calls.filter((c) => c.m === 'GET' && c.path === '/board-chats').length;
    const base = gets();
    f.failGet = true;
    await hydrateBoardChats(VAULT, api as never);
    expect(readBoardChatsSnapshot(VAULT)).toMatchObject({ read: false, readFailed: true });
    f.failGet = false;
    f.getCards = [{ id: 'c_x', board: BOARD, anchor: null, area: null, title: 'Old', open: true, model: { tool: 'claude', model: '' }, turns: [{ id: 't_x', ask: 'a', state: 'done', ids: [], startedAt: 1 }] }];
    await hydrateBoardChats(VAULT, api as never);
    expect(readBoardChatsSnapshot(VAULT)).toMatchObject({ read: true, readFailed: false });
    expect(cards().map((c) => c.id)).toEqual(['c_x']);
    expect(gets() - base).toBe(2);
  });

  it('a running turn found on load is followed and settles', async () => {
    resetBoardChats(VAULT, { wait: async () => { await tick(); } });
    f.jobs.set('job7', { state: 'done', reads: 0, view: { reply: 'Done' } });
    f.getCards = [{ id: 'c_x', board: BOARD, anchor: null, area: null, title: 'Old', open: true, model: { tool: 'claude', model: '' }, turns: [{ id: 't_x', ask: 'a', state: 'running', job: 'job7', ids: [], startedAt: 1 }] }];
    await hydrateBoardChats(VAULT, api as never);
    await flush(40);
    expect(cards()[0].turns[0].state).toBe('done');
  });

  it('ids the server answers as dropped leave the store; a refused write shows Not saved', async () => {
    open('c_a', 't_a');
    await flush();
    f.dropped = ['c_a'];
    open('c_b', 't_b');
    await flush(20);
    expect(cards().map((c) => c.id)).toEqual(['c_b']);
    f.dropped = [];
    f.putStatus = 500;
    tickCard(VAULT, 'c_b'); // a starting turn: marks closing, a write
    await flush(20);
    expect(cards()[0].saved).toBe('failed');
    expect(readBoardChatsSnapshot(VAULT).says.c_b).toBe('notSaved');
  });

  it('a card closed elsewhere (410) closes here and frees its live turn once', async () => {
    open('c_a', 't_a');
    watch('t_a');
    await startTurn(VAULT, BOARD, 't_a', body);
    await flush();
    f.putStatus = 410;
    stopTurn(VAULT, 't_a'); // any change writes the card
    f.stopAnswer = 500;
    await flush(20);
    expect(cards()).toHaveLength(0);
    expect(settles.get('t_a')).toBe(1);
  });
});
