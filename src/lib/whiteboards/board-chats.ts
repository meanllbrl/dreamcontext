/**
 * The board chats' store (task tahtada-ajanla-calisma, contract C5): the small chats a quick edit
 * opens on the board, kept until the owner closes them with the tick. THIS Mac only: a person's
 * conversation, never the team's board file, so the file is gitignored.
 *
 * `state/.board-chats.json` = `{ cards: { [id]: card }, tombstones: { [id]: closedAtMs } }`.
 * - Per-card writes: a PUT replaces ONE whole card, so two windows never overwrite each other's
 *   different cards, and the same PUT sent twice leaves the same file (a retry is always safe).
 * - A DELETE removes the card and leaves a tombstone for 7 days: a late PUT of a closed card is
 *   refused (410), so a closed chat never comes back.
 * - Bounds: one card <= {@link BOARD_CHAT_MAX_BYTES}; the file <= {@link BOARD_CHATS_FILE_MAX_BYTES},
 *   over it the oldest cards with no running turn go first (their ids are answered).
 * - Written under a cross-process lock (a CLI pane and the desktop server may share the vault) by
 *   atomic rename; a symlinked `state/` or file is refused, never followed.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join, sep } from 'node:path';
import { withFileLockSync } from '../file-lock.js';
import { ensureGitignoreEntries } from '../gitignore.js';
import { realPath } from '../real-path.js';
import { isValidWhiteboardSlug } from './validate.js';
import { ELEMENT_ID_RE, QUICK_REPLY_MAX, QUICK_SCOPE_MAX, QUICK_TEXT_MAX } from './quick-edit.js';
import { QUICK_ATTACH_MAX } from './quick-attachments.js';

export const BOARD_CHATS_REL = 'state/.board-chats.json';
/** One card's stored form, serialised. */
export const BOARD_CHAT_MAX_BYTES = 64 * 1024;
/** The whole file. */
export const BOARD_CHATS_FILE_MAX_BYTES = 512 * 1024;
export const BOARD_CHAT_TOMBSTONE_MS = 7 * 24 * 3600_000;
/** Ids one turn may name (what it added or changed: a quick edit builds at most a few hundred). */
const TURN_IDS_MAX = 1200;
const TURNS_MAX = 200;
const TITLE_MAX = 200;
const SHORT_MAX = 64;

export const TURN_STATES = ['starting', 'running', 'done', 'failed', 'stopped', 'unknown'] as const;
export type StoredTurnState = typeof TURN_STATES[number];

/** The page's region tuple: `[x, y, w, h]` in scene coordinates. */
export type StoredRegion = [number, number, number, number];
/** What a finished turn's line says (the result's kind; `undone` after its Undo). */
export const TURN_NOTES = ['done', 'nothing', 'notBoard', 'outOfScope', 'undone'] as const;
export interface StoredTurn {
  id: string;
  ask: string;
  state: StoredTurnState;
  job?: string;
  reply?: string;
  note?: typeof TURN_NOTES[number];
  editId?: string;
  ids: string[];
  sel?: Record<string, unknown> | null;
  area?: StoredRegion | null;
  scope?: { ids: string[]; identities: Record<string, string> } | null;
  atts?: unknown[];
  superAsked?: boolean;
  closing?: boolean;
  startedAt: number;
  endedAt?: number;
}
export interface StoredCard {
  id: string;
  board: string;
  anchor: { x: number; y: number } | null;
  area: StoredRegion | null;
  title: string;
  open: boolean;
  model: { tool: string; model: string };
  turns: StoredTurn[];
}
interface FileShape { cards: Record<string, StoredCard>; tombstones: Record<string, number> }

export class BoardChatError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

// ── the shape ──────────────────────────────────────────────────────────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const idOk = (v: unknown): v is string => typeof v === 'string' && ELEMENT_ID_RE.test(v);

function readRegion(v: unknown): StoredRegion | null | undefined {
  if (v === null || v === undefined) return null;
  if (!Array.isArray(v) || v.length !== 4 || !v.every(num)) return undefined;
  return [v[0], v[1], v[2], v[3]];
}

function readTurn(v: unknown): StoredTurn | null {
  if (!isObj(v)) return null;
  if (!idOk(v.id) || !str(v.ask, QUICK_TEXT_MAX) || !TURN_STATES.includes(v.state as StoredTurnState) || !num(v.startedAt)) return null;
  if (!Array.isArray(v.ids) || v.ids.length > TURN_IDS_MAX || !v.ids.every(idOk)) return null;
  const t: StoredTurn = { id: v.id, ask: v.ask, state: v.state as StoredTurnState, ids: v.ids as string[], startedAt: v.startedAt };
  if (v.job !== undefined) { if (!str(v.job, SHORT_MAX)) return null; t.job = v.job; }
  // A reply is the quick edit's sentence, or the card's own refusal line: within the text limit.
  if (v.reply !== undefined) { if (!str(v.reply, Math.max(QUICK_TEXT_MAX, QUICK_REPLY_MAX))) return null; t.reply = v.reply; }
  if (v.note !== undefined) { if (!TURN_NOTES.includes(v.note as typeof TURN_NOTES[number])) return null; t.note = v.note as typeof TURN_NOTES[number]; }
  if (v.editId !== undefined) { if (!str(v.editId, SHORT_MAX)) return null; t.editId = v.editId; }
  if (v.sel !== undefined && v.sel !== null) { if (!isObj(v.sel)) return null; t.sel = v.sel; }
  if (v.area !== undefined) { const a = readRegion(v.area); if (a === undefined) return null; t.area = a; }
  if (v.scope !== undefined && v.scope !== null) {
    const s = v.scope;
    if (!isObj(s) || !Array.isArray(s.ids) || s.ids.length > QUICK_SCOPE_MAX || !s.ids.every(idOk) || !isObj(s.identities)) return null;
    const identities: Record<string, string> = {};
    for (const [k, val] of Object.entries(s.identities)) {
      if (!idOk(k) || typeof val !== 'string' || !/^-?\d{1,15}:-?\d{1,15}$/.test(val)) return null;
      identities[k] = val;
    }
    t.scope = { ids: s.ids as string[], identities };
  }
  if (v.atts !== undefined) { if (!Array.isArray(v.atts) || v.atts.length > QUICK_ATTACH_MAX || !v.atts.every(isObj)) return null; t.atts = v.atts; }
  if (v.superAsked !== undefined) { if (typeof v.superAsked !== 'boolean') return null; t.superAsked = v.superAsked; }
  if (v.closing !== undefined) { if (typeof v.closing !== 'boolean') return null; t.closing = v.closing; }
  if (v.endedAt !== undefined) { if (!num(v.endedAt)) return null; t.endedAt = v.endedAt; }
  return t;
}

/** One card off the wire or the disk, strictly picked; null when anything is malformed. */
export function readCard(v: unknown): StoredCard | null {
  if (!isObj(v)) return null;
  if (!idOk(v.id) || !isValidWhiteboardSlug(v.board) || !str(v.title, TITLE_MAX) || typeof v.open !== 'boolean') return null;
  let anchor: StoredCard['anchor'] = null;
  if (v.anchor !== null && v.anchor !== undefined) {
    if (!isObj(v.anchor) || !num(v.anchor.x) || !num(v.anchor.y)) return null;
    anchor = { x: v.anchor.x, y: v.anchor.y };
  }
  const area = readRegion(v.area);
  if (area === undefined) return null;
  if (!isObj(v.model) || !str(v.model.tool, SHORT_MAX) || !str(v.model.model, SHORT_MAX)) return null;
  if (!Array.isArray(v.turns) || v.turns.length === 0 || v.turns.length > TURNS_MAX) return null;
  const turns: StoredTurn[] = [];
  for (const raw of v.turns) {
    const t = readTurn(raw);
    if (!t) return null;
    turns.push(t);
  }
  return { id: v.id, board: v.board, anchor, area, title: v.title, open: v.open, model: { tool: v.model.tool, model: v.model.model }, turns };
}

// ── the file ───────────────────────────────────────────────────────────────────────────────────

/** The file's path, or a refusal when `state/` or the file is not plain (symlink, other kind) or
 *  resolves outside the brain. */
export function boardChatsPath(contextRoot: string): string {
  const state = join(contextRoot, 'state');
  const file = join(contextRoot, BOARD_CHATS_REL);
  const refuse = () => new BoardChatError(500, 'unsafe_path', 'state/.board-chats.json is not a plain file in this brain; refusing it.');
  if (existsSync(state) || isLink(state)) {
    if (!lstatSync(state).isDirectory()) throw refuse();
    let root: string;
    try { root = realPath(contextRoot); } catch { throw refuse(); }
    if (!realPath(state).startsWith(root + sep)) throw refuse();
  }
  if (isLink(file) || (existsSync(file) && !lstatSync(file).isFile())) throw refuse();
  return file;
}

function isLink(p: string): boolean {
  try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
}

function readFile(file: string): FileShape {
  if (!existsSync(file)) return { cards: {}, tombstones: {} };
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, 'utf-8')); } catch { return { cards: {}, tombstones: {} }; }
  const out: FileShape = { cards: {}, tombstones: {} };
  if (!isObj(raw)) return out;
  if (isObj(raw.cards)) {
    for (const [id, c] of Object.entries(raw.cards)) {
      const card = readCard(c);
      // A malformed entry is dropped, never a throw.
      if (card && card.id === id) out.cards[id] = card;
    }
  }
  if (isObj(raw.tombstones)) {
    for (const [id, at] of Object.entries(raw.tombstones)) if (idOk(id) && num(at)) out.tombstones[id] = at;
  }
  return out;
}

function lastTouched(c: StoredCard): number {
  let at = 0;
  for (const t of c.turns) at = Math.max(at, t.startedAt, t.endedAt ?? 0);
  return at;
}

const liveTurn = (c: StoredCard) => c.turns.some((t) => t.state === 'running' || t.state === 'starting');

/** Prune tombstones past their week, cards whose board is gone, then the oldest idle cards over
 *  the file bound. Returns the ids dropped by the bound (and by a gone board). */
function prune(data: FileShape, now: number, boards: ReadonlySet<string> | null, keep: string | null): string[] {
  const dropped: string[] = [];
  for (const [id, at] of Object.entries(data.tombstones)) if (now - at > BOARD_CHAT_TOMBSTONE_MS) delete data.tombstones[id];
  if (boards) {
    for (const [id, c] of Object.entries(data.cards)) if (!boards.has(c.board)) { delete data.cards[id]; dropped.push(id); }
  }
  const size = () => Buffer.byteLength(JSON.stringify(data), 'utf-8');
  if (size() <= BOARD_CHATS_FILE_MAX_BYTES) return dropped;
  const idle = Object.values(data.cards).filter((c) => c.id !== keep && !liveTurn(c)).sort((a, b) => lastTouched(a) - lastTouched(b));
  for (const c of idle) {
    if (size() <= BOARD_CHATS_FILE_MAX_BYTES) break;
    delete data.cards[c.id];
    dropped.push(c.id);
  }
  return dropped;
}

function writeFile(contextRoot: string, file: string, data: FileShape): void {
  if (!existsSync(file)) {
    try {
      ensureGitignoreEntries(dirname(contextRoot), ['_dream_context/state/.board-chats.json', '_dream_context/state/.board-chats.json.*'], {
        comment: "dreamcontext: this Mac's board chats (whiteboard quick edit)",
      });
    } catch { /* best-effort: the brain .gitignore carries the lines too */ }
    // A brain that is its own repo reads its own .gitignore (review r1): the lines go there too,
    // so a brain sync never pushes this Mac's asks before `dreamcontext update` adds them.
    try {
      if (existsSync(join(contextRoot, '.gitignore'))) {
        ensureGitignoreEntries(contextRoot, ['state/.board-chats.json', 'state/.board-chats.json.*'], {
          comment: "dreamcontext: this Mac's board chats (whiteboard quick edit)",
        });
      }
    } catch { /* best-effort: migration 0.40.2 adds them on update */ }
  }
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data) + '\n', 'utf-8');
  renameSync(tmp, file);
}

function locked<T>(file: string, fn: () => T): T {
  return withFileLockSync(`${file}.lock`, fn);
}

// ── the operations ─────────────────────────────────────────────────────────────────────────────

export interface BoardChatsRead { cards: StoredCard[]; tombstones: string[] }

/**
 * Every card of this project, for the page's one read. A stored `running` turn whose job the
 * server no longer has (`jobAlive` false), and a stored `starting` turn, read as `unknown`: what
 * load computes is shown, never written back by itself.
 */
export function readBoardChats(contextRoot: string, jobAlive: (board: string, job: string) => boolean): BoardChatsRead {
  const data = readFile(boardChatsPath(contextRoot));
  const cards = Object.values(data.cards).map((c) => ({
    ...c,
    turns: c.turns.map((t) => {
      if (t.state === 'starting') return { ...t, state: 'unknown' as const };
      if (t.state === 'running' && (!t.job || !jobAlive(c.board, t.job))) return { ...t, state: 'unknown' as const };
      return t;
    }),
  }));
  return { cards, tombstones: Object.keys(data.tombstones) };
}

/** Replace one whole card. 410 when it was closed, 413 over its bound, 400 when malformed.
 *  Answers the ids the file bound (or a gone board) dropped. */
export function putBoardChat(contextRoot: string, id: string, raw: unknown, boards: ReadonlySet<string> | null, now = Date.now()): { dropped: string[] } {
  if (!idOk(id)) throw new BoardChatError(400, 'invalid', 'The chat id is not an id.');
  const card = readCard(raw);
  if (!card || card.id !== id) throw new BoardChatError(400, 'invalid', 'The chat is not a board chat.');
  if (Buffer.byteLength(JSON.stringify(card), 'utf-8') > BOARD_CHAT_MAX_BYTES) throw new BoardChatError(413, 'chat_too_big', `A board chat is stored within ${BOARD_CHAT_MAX_BYTES} bytes.`);
  const file = boardChatsPath(contextRoot);
  return locked(file, () => {
    const data = readFile(file);
    if (data.tombstones[id] !== undefined) throw new BoardChatError(410, 'closed', 'This chat was closed.');
    data.cards[id] = card;
    const dropped = prune(data, now, boards, id);
    writeFile(contextRoot, file, data);
    return { dropped };
  });
}

/** Close a card for good: removed, and a tombstone refuses a late write. An absent id succeeds. */
export function deleteBoardChat(contextRoot: string, id: string, now = Date.now()): void {
  if (!idOk(id)) throw new BoardChatError(400, 'invalid', 'The chat id is not an id.');
  const file = boardChatsPath(contextRoot);
  locked(file, () => {
    const data = readFile(file);
    delete data.cards[id];
    data.tombstones[id] = now;
    prune(data, now, null, null);
    writeFile(contextRoot, file, data);
  });
}
