/**
 * The board chats' decisions (task tahtada-ajanla-calisma, contracts C4, C6, C7), pure so root
 * vitest pins them. A Quick request opens a small chat card at the spot it was sent; it stays
 * there until the owner's tick. `boardChatsStore.ts` owns the cards and their jobs,
 * `useBoardChatRunner.ts` the board's one-message slot and queue, `BoardChats.tsx` draws them.
 */
import type { SelectionRef } from './agentDrop';
import type { Attachment } from '../sleepy/chat/composerScratch';
import { QUICK_SCOPE_MAX, type FieldMode, type QuickModel, type QuickScope, type Region } from './quickEditLogic';

/** One card's stored form, serialised (the server's bound, C5). */
export const BOARD_CHAT_MAX_BYTES = 64 * 1024;
/** A follow-up's thread (C1): characters of every ask + reply, and entries. */
export const QUICK_THREAD_CHARS = 6000;
export const QUICK_THREAD_MAX = 40;
const TITLE_MAX = 60;

export type TurnState = 'starting' | 'running' | 'done' | 'failed' | 'stopped' | 'unknown';
/** What a finished turn's line says (the result's kind; `undone` after its Undo). */
export type TurnNote = 'done' | 'nothing' | 'notBoard' | 'outOfScope' | 'undone';

export interface Turn {
  id: string;
  ask: string;
  state: TurnState;
  job?: string;
  reply?: string;
  note?: TurnNote;
  editId?: string;
  /** What this turn added or changed (its follow-up's scope). */
  ids: string[];
  sel: SelectionRef | null;
  area: Region | null;
  scope: QuickScope | null;
  atts: Attachment[];
  superAsked?: boolean;
  /** ✓ pressed while it starts or runs: the card closes once the stop answers. */
  closing?: boolean;
  startedAt: number;
  endedAt?: number;
}

export interface BoardChat {
  id: string;
  board: string;
  /** Scene point the card grows out of. */
  anchor: { x: number; y: number } | null;
  area: Region | null;
  title: string;
  /** Expanded (true) or a pill on its spot (false). Closed cards are gone, never `open: false`. */
  open: boolean;
  model: QuickModel;
  turns: Turn[];
  /** The last write of this card was refused (shown "Not saved"); never stored. */
  saved: 'ok' | 'failed';
}

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
/** An id the server's ELEMENT_ID_RE takes. */
export function chatId(prefix: 'c' | 't', rand: () => number = Math.random): string {
  let s = `${prefix}_`;
  for (let i = 0; i < 16; i += 1) s += ID_CHARS[Math.floor(rand() * ID_CHARS.length)];
  return s;
}

export const isLive = (s: TurnState): boolean => s === 'starting' || s === 'running';
export const liveTurn = (c: BoardChat): Turn | null => c.turns.find((t) => isLive(t.state)) ?? null;
export const newestTurn = (c: BoardChat): Turn => c.turns[c.turns.length - 1];

/** The model a card's turns run on, as its meta line names it ("Sonnet", "Codex"). */
export function modelLabel(m: QuickModel): string {
  const name = m.model || m.tool;
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : '';
}

/** An ask as the owner reads it: each `[Board element … "Label"]` ref shown as `[Label]` (the
 *  stored ask stays raw, the server needs it). The box's queue row, the card and the pills share it. */
export const askLabel = (text: string): string => text.replace(/\[Board elements? [^\]]*?: [^"\]]*"([^"]*)"\]\s*/g, '[$1] ').trim();

/** A card's title: its first ask's first line, shortened. */
export function cardTitle(ask: string): string {
  const line = ask.replace(/\[Board elements? [^\]]*\]\s*/g, '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1).trimEnd()}…` : line;
}

// ── the cards (C4) ───────────────────────────────────────────────────────────────────────────

/** A new card with its first turn, the only open card of its board (the rest become pills). */
export function openCard(cards: readonly BoardChat[], card: Omit<BoardChat, 'open' | 'saved'>): BoardChat[] {
  const next = cards.map((c) => (c.board === card.board && c.open ? { ...c, open: false } : c));
  return [...next, { ...card, open: true, saved: 'ok' }];
}

export function addTurn(cards: readonly BoardChat[], cardId: string, turn: Turn): BoardChat[] {
  const card = cards.find((c) => c.id === cardId);
  if (!card) return [...cards];
  return focusCard(cards, cardId).map((c) => (c.id === cardId ? { ...c, turns: [...c.turns, turn] } : c));
}

/** A start refused before any job existed: the turn goes, and a card left with none. */
export function removeTurn(cards: readonly BoardChat[], turnId: string): BoardChat[] {
  return cards
    .map((c) => (c.turns.some((t) => t.id === turnId) ? { ...c, turns: c.turns.filter((t) => t.id !== turnId) } : c))
    .filter((c) => c.turns.length > 0);
}

export function findTurn(cards: readonly BoardChat[], turnId: string): { card: BoardChat; turn: Turn } | null {
  for (const card of cards) {
    const turn = card.turns.find((t) => t.id === turnId);
    if (turn) return { card, turn };
  }
  return null;
}

/** Patch one turn. A no-op for a turn whose card is closed (gone), so a late read never
 *  reopens it. */
export function settleTurn(cards: readonly BoardChat[], turnId: string, patch: Partial<Turn>): BoardChat[] {
  if (!findTurn(cards, turnId)) return [...cards];
  return cards.map((c) => (c.turns.some((t) => t.id === turnId)
    ? { ...c, turns: c.turns.map((t) => (t.id === turnId ? { ...t, ...patch } : t)) }
    : c));
}

/** The Super took this turn's Ask Super: only on acceptance. */
export function markSuperAsked(cards: readonly BoardChat[], turnId: string): BoardChat[] {
  return settleTurn(cards, turnId, { superAsked: true });
}

export function closeCard(cards: readonly BoardChat[], cardId: string): BoardChat[] {
  return cards.filter((c) => c.id !== cardId);
}

/** "Close done": the finished cards of this board with no queued item. */
export function closeDone(cards: readonly BoardChat[], board: string, held: readonly HeldLink[]): string[] {
  return cards
    .filter((c) => c.board === board && !liveTurn(c) && !held.some((h) => itemCard(h, cards) === c.id))
    .map((c) => c.id);
}

/** One card open at a time per board: this one opens (or folds back to its pill). */
export function focusCard(cards: readonly BoardChat[], cardId: string, open = true): BoardChat[] {
  const card = cards.find((c) => c.id === cardId);
  if (!card) return [...cards];
  return cards.map((c) => {
    if (c.id === cardId) return c.open === open ? c : { ...c, open };
    if (open && c.board === card.board && c.open) return { ...c, open: false };
    return c;
  });
}

/** A follow-up's thread (C1 shape): the card's finished turns, oldest first, the newest kept
 *  within {@link QUICK_THREAD_CHARS} characters and {@link QUICK_THREAD_MAX} entries. */
export function cardThread(card: BoardChat): Array<{ ask: string; reply: string }> {
  const out: Array<{ ask: string; reply: string }> = [];
  let chars = 0;
  for (let i = card.turns.length - 1; i >= 0 && out.length < QUICK_THREAD_MAX; i -= 1) {
    const t = card.turns[i];
    if (isLive(t.state)) continue;
    const entry = { ask: t.ask, reply: t.reply ?? '' };
    const n = entry.ask.length + entry.reply.length;
    if (chars + n > QUICK_THREAD_CHARS) break;
    chars += n;
    out.unshift(entry);
  }
  return out;
}

/** A follow-up's scope ids: what the card's turns added or changed and still exists, newest
 *  turn's first, within {@link QUICK_SCOPE_MAX} (the oldest dropped first). */
export function cardScope(card: BoardChat, exists: (id: string) => boolean): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = card.turns.length - 1; i >= 0; i -= 1) {
    for (const id of card.turns[i].ids) {
      if (out.length >= QUICK_SCOPE_MAX) return out;
      if (!seen.has(id) && exists(id)) { seen.add(id); out.push(id); }
    }
  }
  return out;
}

/** Where a card grows out of: the area's top-right corner, else the selection's, else what the
 *  edit added, else the view's centre. */
export function spotOf(area: Region | null, selBox: Region | null, added: Region | null, centre: { x: number; y: number }): { x: number; y: number } {
  const box = area ?? selBox ?? added;
  return box ? { x: box[0] + box[2], y: box[1] } : centre;
}

export interface View { scrollX: number; scrollY: number; zoom: number }
export const toScreen = (p: { x: number; y: number }, v: View) => ({ x: (p.x + v.scrollX) * v.zoom, y: (p.y + v.scrollY) * v.zoom });

/** Gap between the spot and the card. */
export const CARD_GAP_PX = 12;

/** The open card's painted box: right of its spot, flipped left when it would leave the canvas,
 *  held inside it. Its size never changes with zoom (C4 criterion 4). */
/**
 * The left wall (Excalidraw's properties panel while something is selected), one owner for the
 * card and the pills: `left` moves right of `wall` when the thing fits there; on a view too
 * narrow for that it keeps its place.
 */
export function pastWall(left: number, width: number, wall: number | undefined, canvasWidth: number, inset = 12): number {
  return wall && wall + width <= canvasWidth - inset ? Math.max(left, wall) : left;
}

export function placeCard(spot: { x: number; y: number }, size: { width: number; height: number }, canvas: { width: number; height: number; top?: number; left?: number }, inset = 12): { left: number; top: number } {
  // The left wall: Excalidraw's properties panel while something is selected (it covered the card
  // after an add, since the canvas selects what the add drew). Honoured only when the card fits
  // right of it; on a narrow view the card keeps the whole width.
  let left = spot.x + CARD_GAP_PX;
  if (left + size.width > canvas.width - inset) left = spot.x - CARD_GAP_PX - size.width;
  left = pastWall(Math.max(inset, Math.min(left, canvas.width - inset - size.width)), size.width, canvas.left, canvas.width, inset);
  // Too tall for the room: the head (title, fold, tick) wins and stays under the top strip.
  const ceiling = Math.max(inset, canvas.top ?? 0);
  const top = Math.max(ceiling, Math.min(spot.y - CARD_GAP_PX, canvas.height - inset - size.height));
  return { left: Math.round(left), top: Math.round(top) };
}

export interface StripRect { top: number; bottom: number; left: number; right: number }

/**
 * A card stays where it was asked (owner 27 Nov: "ekranda hep açık şekilde beni takip ediyor
 * benim görüşümde değilse benim görüşüme zorla girmesin olduğu yerde beni beklesin"): its place
 * is chosen ONCE, when it opens with its spot in view (today's {@link placeCard}), kept as an
 * offset from the spot, and from then on moves only with the board. Out of view, it is an edge
 * pointer ({@link edgePointer}) that takes him there.
 */
export interface CardOffset { dx: number; dy: number }

export function cardOffset(spot: { x: number; y: number }, size: { width: number; height: number }, vp: StripRect, inset = 12): CardOffset {
  const p = placeCard(spot, size, { width: vp.right, height: vp.bottom, top: vp.top, left: vp.left }, inset);
  return { dx: p.left - spot.x, dy: p.top - spot.y };
}

/** Is a point inside the visible part of the canvas? */
export const pointInView = (p: { x: number; y: number }, vp: StripRect): boolean => p.x >= vp.left && p.x <= vp.right && p.y >= vp.top && p.y <= vp.bottom;

/** Does a box show any part inside the visible part of the canvas? */
export const boxInView = (b: StripRect, vp: StripRect): boolean => b.left < vp.right && b.right > vp.left && b.top < vp.bottom && b.bottom > vp.top;

/**
 * An edge pointer for something out of view: on the view's edge, on the line from the view's
 * centre to it, kept inside by `inset`. `angle` (degrees, 0 = right, 90 = down) points to it.
 */
export function edgePointer(p: { x: number; y: number }, vp: StripRect, size: { width: number; height: number }, inset = 8): { left: number; top: number; angle: number } {
  const cx = (vp.left + vp.right) / 2;
  const cy = (vp.top + vp.bottom) / 2;
  const dx = p.x - cx;
  const dy = p.y - cy;
  const hw = Math.max(0, (vp.right - vp.left) / 2 - inset);
  const hh = Math.max(0, (vp.bottom - vp.top) / 2 - inset);
  const s = Math.min(dx === 0 ? Infinity : hw / Math.abs(dx), dy === 0 ? Infinity : hh / Math.abs(dy));
  const k = Number.isFinite(s) ? Math.min(1, s) : 0;
  const x = cx + dx * k;
  const y = cy + dy * k;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
  return {
    left: Math.round(clamp(x - size.width / 2, vp.left + inset, vp.right - inset - size.width)),
    top: Math.round(clamp(y - size.height / 2, vp.top + inset, vp.bottom - inset - size.height)),
    angle: Math.round((Math.atan2(dy, dx) * 180) / Math.PI),
  };
}

/** Edge pointers never cover each other: one that meets an earlier one moves along its edge. */
export function spreadPointers<T extends { id: string; left: number; top: number }>(ptrs: readonly T[], size: { width: number; height: number }, vp: StripRect, gap = 6): T[] {
  const placed: T[] = [];
  const meets = (a: { left: number; top: number }, b: { left: number; top: number }) =>
    a.left < b.left + size.width + gap && b.left < a.left + size.width + gap && a.top < b.top + size.height + gap && b.top < a.top + size.height + gap;
  for (const p of [...ptrs].sort((a, b) => a.top - b.top || a.left - b.left)) {
    let cur = { ...p };
    for (let i = 0; i < ptrs.length && placed.some((q) => meets(cur, q)); i++) {
      // Down the edge while there is room, else across it.
      if (cur.top + 2 * size.height + gap <= vp.bottom) cur = { ...cur, top: cur.top + size.height + gap };
      else cur = { ...cur, left: Math.max(vp.left, cur.left - size.width - gap) };
    }
    placed.push(cur);
  }
  return placed;
}

/** The scroll that puts a board point in the middle of a canvas of `size` at `zoom`. */
export function centreOn(p: { x: number; y: number }, size: { width: number; height: number }, zoom: number): { scrollX: number; scrollY: number } {
  return { scrollX: size.width / 2 / zoom - p.x, scrollY: size.height / 2 / zoom - p.y };
}

/**
 * The board's top strip (the bottom strip's twin): the toolbar and the board's title row, drawn
 * over the canvas. Out: the layer-relative ceiling no card or pill goes above, the bottom of the
 * lowest bar that sits in the layer's upper half (a bar lower than that is not a top strip).
 */
export function topStrip(o: { layer: { top: number; height: number }; bars: readonly StripRect[]; gap: number }): number {
  let ceiling = 0;
  for (const b of o.bars) {
    const bottom = b.bottom - o.layer.top;
    if (b.bottom > b.top && bottom > 0 && bottom < o.layer.height / 2) ceiling = Math.max(ceiling, bottom + o.gap);
  }
  return Math.round(ceiling);
}

/**
 * The board's bottom strip, owned in one place (review r2, redesign): the writing box, the board
 * bars (Close done, could not be read) and the corner Super pill. Viewport rects in; out: how far
 * the bars rise to clear the pill, and the layer-relative floor no card or pill crosses, the top
 * of whichever of the three is highest. `bars` are measured WITHOUT their lift.
 */
export function bottomStrip(o: {
  layer: { top: number; height: number };
  box: { top: number } | null;
  pill: StripRect | null;
  bars: readonly StripRect[];
  gap: number;
  minFloor: number;
}): { floor: number; barLift: number } {
  const { layer, box, pill, bars, gap } = o;
  let barLift = 0;
  if (pill) {
    for (const b of bars) {
      if (b.right > pill.left && b.left < pill.right && b.bottom > pill.top && b.top < pill.bottom) barLift = Math.max(barLift, Math.ceil(b.bottom - pill.top + gap));
    }
  }
  const tops = [layer.top + layer.height];
  if (box) tops.push(box.top - gap);
  if (pill) tops.push(pill.top - gap);
  for (const b of bars) tops.push(b.top - barLift - gap);
  const floor = Math.round(Math.max(o.minFloor, Math.min(layer.height, Math.min(...tops) - layer.top)));
  return { floor, barLift };
}

/** Pills kept above the floor: each rests at most at `floor - h`, and pills that would meet step
 *  UP from the floor (nudged in a mirrored space), so none covers another or crosses the floor. */
export function stackPills(pills: ReadonlyArray<{ id: string; left: number; top: number; width: number }>, h: number, floor: number, gap = 6): Map<string, number> {
  const base = floor - h;
  const mirrored = pills.map((p) => ({ ...p, top: base - Math.min(p.top, base) }));
  const out = new Map<string, number>();
  for (const [id, top] of nudgePills(mirrored, h, gap)) out.set(id, base - top);
  return out;
}

/**
 * Pills clear of the open card (a pill under it could not be seen or clicked: the second request
 * after an add opens at the same spot, since the canvas selects what the add drew). Each pill the
 * card's box meets moves just below the card, else just above it, then steps on past the pills
 * already placed; none goes under `ceiling` or past `floor`. `tops` are the stacked tops.
 */
export function clearOfCard(
  pills: ReadonlyArray<{ id: string; left: number; width: number }>,
  tops: ReadonlyMap<string, number>,
  card: StripRect | null,
  h: number,
  o: { floor: number; ceiling: number; gap?: number },
): Map<string, number> {
  const gap = o.gap ?? 6;
  const out = new Map(tops);
  if (!card) return out;
  const across = (p: { left: number; width: number }) => p.left < card.right && card.left < p.left + p.width;
  const meetsCard = (p: { left: number; width: number }, top: number) => across(p) && top < card.bottom + gap && card.top < top + h + gap;
  const placed: Array<{ left: number; width: number; top: number }> = [];
  const free = (p: { left: number; width: number }, top: number) => !meetsCard(p, top)
    && !placed.some((q) => p.left < q.left + q.width && q.left < p.left + p.width && top < q.top + h + gap && q.top < top + h + gap);
  const ordered = [...pills].sort((a, b) => (tops.get(a.id) ?? 0) - (tops.get(b.id) ?? 0) || a.left - b.left);
  // Pills the card does not meet keep their place; the others are fitted around them.
  const moving = ordered.filter((p) => meetsCard(p, tops.get(p.id) ?? 0));
  for (const p of ordered) if (!moving.includes(p)) placed.push({ left: p.left, width: p.width, top: tops.get(p.id) ?? 0 });
  for (const p of moving) {
    let top: number | null = null;
    for (let y = card.bottom + gap; y + h <= o.floor; y += 2) if (free(p, y)) { top = y; break; }
    if (top === null) for (let y = card.top - gap - h; y >= o.ceiling; y -= 2) if (free(p, y)) { top = y; break; }
    // No room above or below (a card filling the view): it stays at the floor, the card's lower edge.
    if (top === null) top = Math.max(o.ceiling, o.floor - h);
    placed.push({ left: p.left, width: p.width, top });
    out.set(p.id, Math.round(top));
  }
  return out;
}

/** Pills on nearby spots step down so none covers another (each `h` tall). */
export function nudgePills(pills: ReadonlyArray<{ id: string; left: number; top: number; width: number }>, h: number, gap = 6): Map<string, number> {
  const placed: Array<{ left: number; top: number; width: number }> = [];
  const out = new Map<string, number>();
  for (const p of [...pills].sort((a, b) => a.top - b.top || a.left - b.left)) {
    let top = p.top;
    for (;;) {
      const hit = placed.find((q) => p.left < q.left + q.width && q.left < p.left + p.width && top < q.top + h + gap && q.top < top + h + gap);
      if (!hit) break;
      top = hit.top + h + gap;
    }
    placed.push({ left: p.left, top, width: p.width });
    out.set(p.id, top);
  }
  return out;
}

/** A stored `starting` turn (the page closed mid-start) shows as unknown: display only. */
export function reviveOnLoad(card: BoardChat): BoardChat {
  if (!card.turns.some((t) => t.state === 'starting')) return card;
  return { ...card, turns: card.turns.map((t) => (t.state === 'starting' ? { ...t, state: 'unknown' as const } : t)) };
}

// ── stored form (C4/C5) ──────────────────────────────────────────────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const STATES: readonly TurnState[] = ['starting', 'running', 'done', 'failed', 'stopped', 'unknown'];
const NOTES: readonly TurnNote[] = ['done', 'nothing', 'notBoard', 'outOfScope', 'undone'];
const region = (v: unknown): Region | null => (Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === 'number' && Number.isFinite(n)) ? [v[0], v[1], v[2], v[3]] : null);

function readTurn(v: unknown): Turn | null {
  if (!isObj(v) || typeof v.id !== 'string' || typeof v.ask !== 'string' || !STATES.includes(v.state as TurnState) || typeof v.startedAt !== 'number') return null;
  if (!Array.isArray(v.ids) || !v.ids.every((x) => typeof x === 'string')) return null;
  const t: Turn = { id: v.id, ask: v.ask, state: v.state as TurnState, ids: v.ids as string[], sel: null, area: region(v.area), scope: null, atts: [], startedAt: v.startedAt };
  if (typeof v.job === 'string') t.job = v.job;
  if (typeof v.reply === 'string') t.reply = v.reply;
  if (NOTES.includes(v.note as TurnNote)) t.note = v.note as TurnNote;
  if (typeof v.editId === 'string') t.editId = v.editId;
  if (isObj(v.sel) && Array.isArray(v.sel.ids) && region(v.sel.box)) t.sel = v.sel as unknown as SelectionRef;
  if (isObj(v.scope) && Array.isArray(v.scope.ids) && isObj(v.scope.identities)) t.scope = v.scope as unknown as QuickScope;
  if (Array.isArray(v.atts)) t.atts = v.atts.filter(isObj) as unknown as Attachment[];
  if (v.superAsked === true) t.superAsked = true;
  if (v.closing === true) t.closing = true;
  if (typeof v.endedAt === 'number') t.endedAt = v.endedAt;
  return t;
}

/** The server's cards: a malformed entry is dropped, never a throw. */
export function readCards(raw: unknown): BoardChat[] {
  if (!Array.isArray(raw)) return [];
  const out: BoardChat[] = [];
  for (const v of raw) {
    try {
      if (!isObj(v) || typeof v.id !== 'string' || typeof v.board !== 'string' || typeof v.title !== 'string' || !Array.isArray(v.turns)) continue;
      const turns = v.turns.map(readTurn);
      if (turns.length === 0 || turns.some((t) => !t)) continue;
      const m = isObj(v.model) ? v.model : {};
      const anchor = isObj(v.anchor) && typeof v.anchor.x === 'number' && typeof v.anchor.y === 'number' ? { x: v.anchor.x, y: v.anchor.y } : null;
      out.push(reviveOnLoad({
        id: v.id, board: v.board, anchor, area: region(v.area), title: v.title, open: v.open === true,
        model: { tool: (m.tool === 'codex' || m.tool === 'antigravity' ? m.tool : 'claude'), model: typeof m.model === 'string' ? m.model : '' },
        turns: turns as Turn[], saved: 'ok',
      }));
    } catch { /* dropped */ }
  }
  return out;
}

/** An attachment as stored: its pointer, never its preview bytes. */
const storedAtt = (a: Attachment) => ({ id: a.id, kind: a.kind, name: a.name, ...(a.path ? { path: a.path } : {}) });
/** The server's bounds a stored card never exceeds (review r1: a refused write is refused for good). */
export const STORED_ATTS_MAX = 6;
export const STORED_TURNS_MAX = 200;
/** What a turn actually sent: uploaded, not refused, at most {@link STORED_ATTS_MAX}. */
const sentAtts = (atts: readonly Attachment[]) => atts.filter((a) => !a.failed && !a.uploading && !!a.path).slice(0, STORED_ATTS_MAX);

/**
 * The only stored form of a card. `sel`, `scope` and `atts` stay on the running turn and the
 * newest turn (Undo and Ask Super read them); older finished turns keep `{ask, reply, ids, state,
 * superAsked}`. The oldest finished turns go until the card is within {@link BOARD_CHAT_MAX_BYTES}.
 * With at most one live turn per card, the output is always within the bound.
 */
export function storedCard(card: BoardChat): Record<string, unknown> {
  const last = card.turns.length - 1;
  const turnOut = (t: Turn, i: number): Record<string, unknown> => {
    const full = i === last || isLive(t.state);
    const o: Record<string, unknown> = { id: t.id, ask: t.ask, state: t.state, ids: t.ids.slice(0, 1200), startedAt: t.startedAt };
    if (t.reply !== undefined) o.reply = t.reply;
    if (t.superAsked) o.superAsked = true;
    if (full) {
      if (t.job) o.job = t.job;
      if (t.note) o.note = t.note;
      if (t.editId) o.editId = t.editId;
      if (t.sel) o.sel = { n: t.sel.n, ids: t.sel.ids, box: t.sel.box, one: t.sel.one };
      if (t.area) o.area = t.area;
      if (t.scope) o.scope = t.scope;
      const atts = sentAtts(t.atts);
      if (atts.length) o.atts = atts.map(storedAtt);
      if (t.closing) o.closing = true;
    } else if (t.note) o.note = t.note;
    if (t.endedAt !== undefined) o.endedAt = t.endedAt;
    return o;
  };
  const head = { id: card.id, board: card.board, anchor: card.anchor, area: card.area, title: card.title, open: card.open, model: { tool: card.model.tool, model: card.model.model } };
  let turns = card.turns.map(turnOut);
  const size = (ts: unknown[]) => new TextEncoder().encode(JSON.stringify({ ...head, turns: ts })).length;
  while (turns.length > 1 && (turns.length > STORED_TURNS_MAX || size(turns) > BOARD_CHAT_MAX_BYTES)) {
    const k = turns.findIndex((t) => !isLive(t.state as TurnState));
    if (k < 0 || k === turns.length - 1) break;
    turns = [...turns.slice(0, k), ...turns.slice(k + 1)];
  }
  // A single turn over the bound (very long ids): its ids are what goes.
  if (size(turns) > BOARD_CHAT_MAX_BYTES) turns = turns.map((t) => ({ ...t, ids: [], sel: undefined, scope: undefined }));
  return { ...head, turns };
}

// ── the turn lifecycle (C6) ──────────────────────────────────────────────────────────────────

export type TurnEvent =
  | { kind: 'tick' }
  | { kind: 'stop' }
  /** The start's POST answered with a job. */
  | { kind: 'accepted'; job: string }
  /** The start was refused before any job existed (a deleted save, a too-big scope, a refused
   *  POST, a thrown error). */
  | { kind: 'refused' }
  /** The job's real end. */
  | { kind: 'ended'; outcome: 'done' | 'failed' | 'stopped' }
  /** A stop answered `done` while applying: follow on to the real done. */
  | { kind: 'applying' }
  /** The job is gone (404). */
  | { kind: 'gone' }
  /** The stop request failed (network, 5xx). */
  | { kind: 'stopFailed' }
  | { kind: 'editorGone' }
  | { kind: 'attach' }
  | { kind: 'writeRefused' };

/** A card's passing word. `waitSame` / `waitCapacity`: its job is queued on the server (the same shapes are being edited; this Mac runs its most). */
export type Says = 'stopping' | 'couldNotStop' | 'notSaved' | 'waitSame' | 'waitCapacity' | null;

export interface TurnStep {
  /** `removed`: the turn goes (a refused start). */
  state: TurnState | 'removed';
  closing: boolean;
  /** True on exactly one event per turn: the first that takes it out of starting/running. */
  release: boolean;
  /** Stop the job now. */
  stop: boolean;
  /** Close the card now. */
  close: boolean;
  says: Says;
}

/** The C6 table: the store, the runner and the card act only on its answer. */
export function nextTurn(turn: Pick<Turn, 'state' | 'closing'>, ev: TurnEvent): TurnStep {
  const closing = !!turn.closing;
  const same: TurnStep = { state: turn.state, closing, release: false, stop: false, close: false, says: null };
  if (ev.kind === 'writeRefused') return { ...same, says: 'notSaved' };
  if (ev.kind === 'editorGone' || ev.kind === 'attach') return same;
  if (turn.state === 'starting') {
    if (ev.kind === 'tick') return { ...same, closing: true, says: 'stopping' };
    if (ev.kind === 'refused') return { ...same, state: 'removed', release: true, close: closing };
    if (ev.kind === 'accepted') return closing ? { ...same, state: 'running', stop: true, says: 'stopping' } : { ...same, state: 'running' };
    return same;
  }
  if (turn.state === 'running') {
    switch (ev.kind) {
      case 'tick': return { ...same, closing: true, stop: true, says: 'stopping' };
      case 'stop': return { ...same, stop: true, says: 'stopping' };
      // An edit already landing keeps the card open with its Undo.
      case 'applying': return { ...same, closing: false };
      case 'ended': return { state: ev.outcome, closing: false, release: true, stop: false, close: closing && ev.outcome !== 'done', says: null };
      case 'gone': return { state: 'unknown', closing: false, release: true, stop: false, close: closing, says: null };
      case 'stopFailed': return { ...same, closing: false, says: 'couldNotStop' };
      default: return same;
    }
  }
  // Finished: nothing counts again; the tick closes.
  if (ev.kind === 'tick') return { ...same, close: true };
  return same;
}

// ── the slot and the queue (C7) ──────────────────────────────────────────────────────────────

/** A queued message's link to a card: a follow-up (`cardId`) or an Ask Super (`turnOf`). */
export interface HeldLink { cardId?: string; turnOf?: string }

export interface HeldItem extends HeldLink {
  id: number;
  text: string;
  mode: FieldMode;
  area: Region | null;
  sel: SelectionRef | null;
  scope: QuickScope | null;
  atts: Attachment[];
  box: Region | null;
  /** The canvas selection when the owner pressed send (a key): its landing selects its drawing
   *  only while the selection is still this one (review r2: a queued job starts much later). */
  selKey?: string;
  /** The AI Team member it goes to (set exactly when `mode === 'member'`), and its name for the
   *  queue row and the note line (plan tahta-uye-sohbet M4). */
  member?: string;
  memberName?: string;
}

/** The card an item belongs to (an Ask Super's by its turn). */
export function itemCard(h: HeldLink, cards: readonly BoardChat[]): string | null {
  if (h.cardId) return h.cardId;
  if (h.turnOf) return findTurn(cards, h.turnOf)?.card.id ?? null;
  return null;
}

/** Was the item's card closed (it named one that no longer exists)? */
const cardClosed = (h: HeldLink, cards: readonly BoardChat[]): boolean =>
  (!!h.cardId && !cards.some((c) => c.id === h.cardId)) || (!!h.turnOf && !findTurn(cards, h.turnOf));

/** May this item start now (Send now's rule, without the counter): its card still open and,
 *  for a follow-up, not running. */
export function itemBlocked(h: HeldLink, cards: readonly BoardChat[]): 'closed' | 'running' | null {
  if (cardClosed(h, cards)) return 'closed';
  if (h.cardId) {
    const card = cards.find((c) => c.id === h.cardId);
    if (card && liveTurn(card)) return 'running';
  }
  return null;
}

/**
 * The drain (owner 27 Nov: "yeni bir session değil mi her mesaj?"): every Quick item is its own
 * job and never waits for the slot; it waits only while its card's turn runs, one per card, in
 * order. The Super keeps one message in flight: its oldest item starts only when `superFree`.
 * Items whose card was closed are dropped and never start. The server makes a Quick job that
 * touches the same shapes or area wait for the earlier one (quick-edit-jobs.ts). A member item
 * (plan tahta-uye-sohbet Decision 5) starts at once like a Quick one: it never takes or waits for
 * the Super's slot.
 */
export function drainReady<T extends HeldLink & { mode: FieldMode }>(held: readonly T[], superFree: boolean, cards: readonly BoardChat[]): { start: T[]; drop: T[] } {
  const drop = held.filter((h) => cardClosed(h, cards));
  const start: T[] = [];
  const cardsTaken = new Set<string>();
  let superTaken = !superFree;
  for (const h of held) {
    if (drop.includes(h) || itemBlocked(h, cards)) continue;
    if (h.mode === 'super') {
      if (superTaken) continue;
      superTaken = true;
      start.push(h);
      continue;
    }
    const card = itemCard(h, cards);
    if (card) { if (cardsTaken.has(card)) continue; cardsTaken.add(card); }
    start.push(h);
  }
  return { start, drop };
}

/** Closing a card removes every queued item that names it (C6). */
export function dropCardItems<T extends HeldLink>(held: readonly T[], cardId: string, cards: readonly BoardChat[]): T[] {
  return held.filter((h) => itemCard(h, cards) !== cardId);
}
