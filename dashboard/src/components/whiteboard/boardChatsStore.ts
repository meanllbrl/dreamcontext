/**
 * The board chats' client store (task tahtada-ajanla-calisma, C5): one module store per vault,
 * filled by ONE read in the whiteboard page's hydrate gate, outliving every editor. It owns every
 * turn's job: it starts it, follows it to its real end (whatever board is open, or none) and
 * settles the card, so a turn that ends while its board is closed shows its result and Undo on
 * return. Every change of a card is written to the server as that whole card, through a per-card
 * queue with one write in flight (the newest pending write replaces an unsent older one; a
 * DELETE is final). Every rule it acts on is in `boardChatsLogic.ts` (`nextTurn`, C6).
 */
import { useCallback, useSyncExternalStore } from 'react';
import type { ApiClient, RequestError } from '../../api/client';
import { quickCalls, type QuickStartBody } from '../../hooks/useQuickEdit';
import { lineOfJob, type QuickJobView } from './quickEditLogic';
import {
  addTurn, closeCard, findTurn, isLive, nextTurn, openCard, readCards, removeTurn, settleTurn, storedCard,
  type BoardChat, type Says, type Turn, type TurnEvent,
} from './boardChatsLogic';

export type ChatsApi = Pick<ApiClient, 'get' | 'post' | 'put' | 'del'>;

type WriteOp = { kind: 'put' } | { kind: 'del' };

interface Settle { promise: Promise<QuickJobView | null>; resolve: (v: QuickJobView | null) => void; done: boolean }

interface VaultStore {
  api: ChatsApi | null;
  /** Read once in this page's life (its own flag, never the prefs flag). */
  read: boolean;
  readFailed: boolean;
  reading: Promise<void> | null;
  cards: BoardChat[];
  says: Record<string, Says>;
  words: (key: string) => string;
  listeners: Set<() => void>;
  snap: Snapshot;
  writes: Map<string, { busy: boolean; pending: WriteOp | null; deleted: boolean }>;
  /** Deletes that failed: re-sent with the next write while the page is open. */
  retryDel: Set<string>;
  followers: Set<string>;
  settles: Map<string, Settle>;
  /** A finished turn's job view (its elements), for the runner that lands it. Memory only. */
  views: Map<string, QuickJobView>;
  wait: (ms: number) => Promise<void>;
}

export interface Snapshot { read: boolean; readFailed: boolean; cards: BoardChat[]; says: Record<string, Says> }

const stores = new Map<string, VaultStore>();

function storeOf(vault: string): VaultStore {
  let s = stores.get(vault);
  if (!s) {
    s = {
      api: null, read: false, readFailed: false, reading: null, cards: [], says: {}, words: (k) => k,
      listeners: new Set(), snap: { read: false, readFailed: false, cards: [], says: {} },
      writes: new Map(), retryDel: new Set(), followers: new Set(), settles: new Map(), views: new Map(),
      wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    };
    stores.set(vault, s);
  }
  return s;
}

function notify(s: VaultStore): void {
  s.snap = { read: s.read, readFailed: s.readFailed, cards: s.cards, says: s.says };
  for (const l of s.listeners) l();
}

/** Tests: a clean slate, and a fake clock for the follow loop. */
export function resetBoardChats(vault: string, opts: { wait?: (ms: number) => Promise<void> } = {}): void {
  stores.delete(vault);
  if (opts.wait) storeOf(vault).wait = opts.wait;
}

/** How the store words a settled turn (the page's `t`). */
export function setBoardChatWords(vault: string, words: (key: string) => string): void {
  storeOf(vault).words = words;
}

export function readBoardChatsSnapshot(vault: string): Snapshot {
  return storeOf(vault).snap;
}

export function isBoardChatsRead(vault: string): boolean {
  return storeOf(vault).read;
}

// ── the one read (C5) ────────────────────────────────────────────────────────────────────────

/** The page's hydrate gate: read the cards once. A failed read resolves too, marks the store
 *  unread and says so ("Chats could not be read"); the next page mount reads again. */
export function hydrateBoardChats(vault: string, api: ChatsApi): Promise<void> {
  const s = storeOf(vault);
  s.api = api;
  if (s.read) return Promise.resolve();
  if (s.reading) return s.reading;
  s.reading = api.get<{ cards: unknown; tombstones?: unknown }>('/board-chats').then((r) => {
    s.cards = readCards(r.cards);
    s.read = true;
    s.readFailed = false;
    notify(s);
    for (const c of s.cards) for (const t of c.turns) if (t.state === 'running') void follow(vault, t.id);
  }, () => {
    s.read = false;
    s.readFailed = true;
    notify(s);
  }).finally(() => { s.reading = null; });
  return s.reading;
}

// ── writes (C5: per card, one in flight, whole-card replace) ─────────────────────────────────

/** Replace the cards; every card that changed (by reference) or went is written. */
function commit(s: VaultStore, next: BoardChat[]): void {
  const before = new Map(s.cards.map((c) => [c.id, c]));
  const after = new Map(next.map((c) => [c.id, c]));
  s.cards = next;
  for (const [id, c] of after) if (before.get(id) !== c) queueWrite(s, id, { kind: 'put' });
  for (const id of before.keys()) if (!after.has(id)) { queueWrite(s, id, { kind: 'del' }); delete s.says[id]; }
  notify(s);
}

function queueWrite(s: VaultStore, id: string, op: WriteOp): void {
  let w = s.writes.get(id);
  if (!w) { w = { busy: false, pending: null, deleted: false }; s.writes.set(id, w); }
  if (w.deleted) return;
  if (w.pending?.kind === 'del') return;
  w.pending = op;
  if (!w.busy) void pump(s, id);
}

async function pump(s: VaultStore, id: string): Promise<void> {
  const w = s.writes.get(id);
  if (!w || w.busy || !w.pending || !s.api) return;
  const api = s.api;
  w.busy = true;
  const op = w.pending;
  w.pending = null;
  // A delete that failed earlier rides along with this write.
  for (const gone of [...s.retryDel]) {
    if (gone === id) continue;
    s.retryDel.delete(gone);
    api.del(`/board-chats/${encodeURIComponent(gone)}`).catch(() => { s.retryDel.add(gone); });
  }
  try {
    if (op.kind === 'del') {
      w.deleted = true;
      try { await api.del(`/board-chats/${encodeURIComponent(id)}`); } catch { s.retryDel.add(id); }
    } else {
      const card = s.cards.find((c) => c.id === id);
      if (card) {
        try {
          const r = await api.put<{ dropped?: string[] }>(`/board-chats/${encodeURIComponent(id)}`, { card: storedCard(card) });
          let changed = false;
          if (card.saved === 'failed') { s.cards = s.cards.map((c) => (c.id === id ? { ...c, saved: 'ok' } : c)); changed = true; }
          // Ids the server's bound dropped leave the store too, so no PUT writes them back.
          const dropped = new Set(r?.dropped ?? []);
          if (dropped.size) { s.cards = s.cards.filter((c) => !dropped.has(c.id)); changed = true; }
          if (changed) notify(s);
        } catch (err) {
          const status = (err as RequestError).status;
          if (status === 410) {
            // Closed elsewhere: the card closes here too, its turn's slot freed once.
            const c = s.cards.find((x) => x.id === id);
            w.deleted = true;
            s.cards = s.cards.filter((x) => x.id !== id);
            if (c) for (const t of c.turns) if (isLive(t.state)) resolveSettle(s, t.id);
            notify(s);
          } else {
            const c = s.cards.find((x) => x.id === id);
            const step = c ? nextTurn(c.turns[c.turns.length - 1], { kind: 'writeRefused' }) : null;
            s.cards = s.cards.map((x) => (x.id === id ? { ...x, saved: 'failed' } : x));
            if (step?.says) s.says = { ...s.says, [id]: step.says };
            notify(s);
          }
        }
      }
    }
  } finally {
    w.busy = false;
    if (w.pending) void pump(s, id);
  }
}

// ── cards ────────────────────────────────────────────────────────────────────────────────────

export function storeOpenCard(vault: string, card: Omit<BoardChat, 'open' | 'saved'>): void {
  const s = storeOf(vault);
  commit(s, openCard(s.cards, card));
  settleOf(s, card.turns[card.turns.length - 1].id);
}

export function storeAddTurn(vault: string, cardId: string, turn: Turn): boolean {
  const s = storeOf(vault);
  if (!s.cards.some((c) => c.id === cardId)) return false;
  commit(s, addTurn(s.cards, cardId, turn));
  settleOf(s, turn.id);
  return true;
}

export function storeMutate(vault: string, fn: (cards: BoardChat[]) => BoardChat[]): void {
  const s = storeOf(vault);
  commit(s, fn(s.cards));
}

export function storeClose(vault: string, cardIds: readonly string[]): void {
  const s = storeOf(vault);
  let next = s.cards;
  for (const id of cardIds) next = closeCard(next, id);
  commit(s, next);
}

// ── turns (C6) ───────────────────────────────────────────────────────────────────────────────

function settleOf(s: VaultStore, turnId: string): Settle {
  let st = s.settles.get(turnId);
  if (!st) {
    let resolve!: (v: QuickJobView | null) => void;
    const promise = new Promise<QuickJobView | null>((r) => { resolve = r; });
    st = { promise, resolve, done: false };
    s.settles.set(turnId, st);
  }
  return st;
}

function resolveSettle(s: VaultStore, turnId: string): void {
  const st = settleOf(s, turnId);
  if (st.done) return;
  st.done = true;
  st.resolve(s.views.get(turnId) ?? null);
}

/** Resolves once, on the first event that takes the turn out of starting/running (at once for
 *  a turn that is not live or not here), with the job's view when it has one. */
export function settled(vault: string, turnId: string): Promise<QuickJobView | null> {
  const s = storeOf(vault);
  const found = findTurn(s.cards, turnId);
  if (!found || !isLive(found.turn.state)) resolveSettle(s, turnId);
  return settleOf(s, turnId).promise;
}

/** Apply one C6 event to a turn and act on the table's answer. */
export function turnEvent(vault: string, turnId: string, ev: TurnEvent, patch: Partial<Turn> = {}): void {
  const s = storeOf(vault);
  const found = findTurn(s.cards, turnId);
  if (!found) { if (ev.kind === 'refused' || ev.kind === 'gone' || ev.kind === 'ended') resolveSettle(s, turnId); return; }
  const step = nextTurn(found.turn, ev);
  const cardId = found.card.id;
  let next: BoardChat[];
  if (step.state === 'removed') next = removeTurn(s.cards, turnId);
  else next = settleTurn(s.cards, turnId, { ...patch, state: step.state, closing: step.closing || undefined, ...(step.release ? { endedAt: Date.now() } : {}) });
  if (step.close) next = closeCard(next, cardId);
  s.says = { ...s.says };
  if (step.says) s.says[cardId] = step.says;
  else if (step.release || ev.kind === 'applying') delete s.says[cardId];
  commit(s, next);
  if (step.release) resolveSettle(s, turnId);
  if (step.stop) void sendStop(vault, turnId);
}

/** Start a turn's job: the POST through the board's own quick calls, the job written onto the
 *  turn, followed to its real end. A refusal removes the turn (and a card left with none). */
export async function startTurn(vault: string, board: string, turnId: string, body: QuickStartBody): Promise<{ ok: true } | { ok: false; status: number; code: string }> {
  const s = storeOf(vault);
  if (!s.api) { turnEvent(vault, turnId, { kind: 'refused' }); return { ok: false, status: 0, code: 'no_api' }; }
  const r = await quickCalls(s.api, board, s.wait).start(body);
  if (!r.ok) { turnEvent(vault, turnId, { kind: 'refused' }); return { ok: false, status: r.status, code: r.code }; }
  turnEvent(vault, turnId, { kind: 'accepted', job: r.job }, { job: r.job });
  void follow(vault, turnId);
  return { ok: true };
}

/** A start refused before the POST (a deleted save, a too-big scope, a thrown error). */
export function refuseTurn(vault: string, turnId: string): void {
  turnEvent(vault, turnId, { kind: 'refused' });
}

/** The words and ids a finished job leaves on its turn. */
function settleData(view: QuickJobView, words: (key: string) => string): Partial<Turn> {
  const line = lineOfJob(view, words);
  const ids = (view.elements ?? []).filter((e) => e.isDeleted !== true).map((e) => e.id);
  switch (line.kind) {
    case 'done': {
      let reply = line.reply;
      if (line.skipped > 0) reply += ` ${line.skipped === 1 ? words('whiteboard.quick.skippedOne') : words('whiteboard.quick.skipped').replace('{n}', String(line.skipped))}`;
      if (line.dropped > 0) reply += ` ${words('whiteboard.quick.dropped').replace('{n}', String(line.dropped))}`;
      return { reply, note: 'done', editId: line.editId ?? undefined, ids };
    }
    case 'nothing': case 'notBoard': case 'outOfScope': return { reply: line.reply, note: line.kind, ids };
    case 'failed': return { reply: line.text, ids };
    case 'stopped': return { reply: words('whiteboard.quick.stopped'), ids };
    default: return { ids };
  }
}

/** Follow a running turn's job to its real end. One follower per turn id, ever; it never stops
 *  because an editor went, only at the job's terminal state or a 404. */
export async function follow(vault: string, turnId: string): Promise<void> {
  const s = storeOf(vault);
  if (s.followers.has(turnId) || !s.api) return;
  const found = findTurn(s.cards, turnId);
  if (!found || !found.turn.job) return;
  s.followers.add(turnId);
  const signal = { stopped: false };
  const cardId = found.card.id;
  // A job the server holds back says why on its card, until it runs (one owner: `waitingSays`).
  const onRead = (v: QuickJobView) => {
    const cur = s.says[cardId] ?? null;
    const next = waitingSays(v, cur);
    if (next === cur) return;
    s.says = { ...s.says };
    if (next) s.says[cardId] = next; else delete s.says[cardId];
    notify(s);
  };
  const r = await quickCalls(s.api, found.card.board, s.wait).follow(found.turn.job, onRead, signal);
  if (r.kind === 'gone') { turnEvent(vault, turnId, { kind: 'gone' }, { reply: s.words('whiteboard.chat.unknown') }); return; }
  if (r.kind !== 'done') return;
  s.views.set(turnId, r.view);
  const outcome = r.view.state === 'done' ? 'done' : r.view.state === 'stopped' ? 'stopped' : 'failed';
  turnEvent(vault, turnId, { kind: 'ended', outcome }, settleData(r.view, s.words));
}

/** A card's word for a polled job: a queued job's reason; once it runs, a waiting word goes. Any
 *  other word (stopping, could not stop, not saved) is never replaced here. */
export function waitingSays(v: QuickJobView, cur: Says): Says {
  const want: Says = v.state === 'queued' && v.waiting ? (v.waiting === 'same' ? 'waitSame' : 'waitCapacity') : null;
  if (cur !== null && cur !== 'waitSame' && cur !== 'waitCapacity') return cur;
  return want;
}

async function sendStop(vault: string, turnId: string): Promise<void> {
  const s = storeOf(vault);
  const found = findTurn(s.cards, turnId);
  if (!found || !found.turn.job || !s.api) return;
  const r = await quickCalls(s.api, found.card.board, s.wait).stop(found.turn.job);
  if (r.kind === 'stopped') turnEvent(vault, turnId, { kind: 'ended', outcome: 'stopped' }, { reply: s.words('whiteboard.quick.stopped') });
  else if (r.kind === 'done') turnEvent(vault, turnId, { kind: 'applying' });
  else if (r.kind === 'gone') turnEvent(vault, turnId, { kind: 'gone' }, { reply: s.words('whiteboard.chat.unknown') });
  else turnEvent(vault, turnId, { kind: 'stopFailed' });
}

/** Stop: the card's running turn. */
export function stopTurn(vault: string, turnId: string): void {
  turnEvent(vault, turnId, { kind: 'stop' });
}

/** The tick (✓): a live turn is stopped first (C6), a finished card closes. The caller removes
 *  the card's queued items before (the runner's queue). */
export function tickCard(vault: string, cardId: string): void {
  const s = storeOf(vault);
  const card = s.cards.find((c) => c.id === cardId);
  if (!card) return;
  const live = card.turns.find((t) => isLive(t.state));
  turnEvent(vault, (live ?? card.turns[card.turns.length - 1]).id, { kind: 'tick' });
}

/** The job view a finished turn landed with (null: none in this page's memory). */
export function turnView(vault: string, turnId: string): QuickJobView | null {
  return storeOf(vault).views.get(turnId) ?? null;
}

// ── React ────────────────────────────────────────────────────────────────────────────────────

export function useBoardChats(vault: string): Snapshot {
  const subscribe = useCallback((cb: () => void) => {
    const s = storeOf(vault);
    s.listeners.add(cb);
    return () => { s.listeners.delete(cb); };
  }, [vault]);
  return useSyncExternalStore(subscribe, () => storeOf(vault).snap);
}
