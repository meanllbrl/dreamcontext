/**
 * Guest-change records (wb-paylasim-yetki D5, G5): what Edit-level guests of one live link changed
 * on a board, per share and per ROUND, so the owner can put it all back ("Undo all").
 *
 * `whiteboards/.locks/guest/<slug>.<share>.<round>.json` (store.ts {@link guestRecordPath}):
 * `{share, round, names, at, undoneAt, added, changed, before, after}`. For every element a guest
 * copy WON on: its copy before the round (`changed` + `before[id]`) or `added`, and the identity
 * the guest left (`after[id]`). An Undo closes the round; a guest write after it opens the next.
 * Records live 30 days (pruned at each write); a trashed board drops its records.
 *
 * Every function that writes runs inside `mutateWhiteboard`'s fn or hooks, under the board lock.
 */
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { ELEMENT_ID_RE, undoQuickEdit } from './quick-edit.js';
import { GUEST_SHARE_ID_RE, guestJournalDir, guestRecordPath, identityKey } from './store.js';
import type { WhiteboardElement } from './widgets.js';

export const GUEST_RECORD_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** A record is read only below this size (it holds at most a few boards' worth of copies). */
export const GUEST_RECORD_MAX_BYTES = 16 * 1024 * 1024;
const IDENTITY_RE = /^-?\d{1,15}:-?\d{1,15}$/;
/** A guest name's ceiling, in characters (code points): the one measure the writer and this reader share. */
export const GUEST_NAME_MAX = 40;
const NAMES_MAX = 200;
/** A guest name's length in characters (code points), never UTF-16 units. */
export const guestNameLength = (n: string): number => [...n].length;

/** A record that would not read back: the guest write that made it is refused, nothing is written. */
export class GuestRecordInvalidError extends Error {
  constructor(readonly reason: string) { super(`guest record would not read back: ${reason}`); }
}

export interface GuestRecord {
  share: string;
  round: number;
  /** Every guest name seen writing in this round, in order, each once. */
  names: string[];
  /** Last write (ISO). */
  at: string;
  undoneAt: string | null;
  added: string[];
  changed: string[];
  before: Record<string, WhiteboardElement>;
  after: Record<string, string>;
}

/** A record read back from disk, checked; null for anything off shape. */
export function readGuestRecord(raw: unknown): GuestRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.share !== 'string' || !GUEST_SHARE_ID_RE.test(o.share)) return null;
  if (typeof o.round !== 'number' || !Number.isInteger(o.round) || o.round < 1) return null;
  if (typeof o.at !== 'string' || Number.isNaN(Date.parse(o.at))) return null;
  if (o.undoneAt !== null && (typeof o.undoneAt !== 'string' || Number.isNaN(Date.parse(o.undoneAt)))) return null;
  if (!Array.isArray(o.names) || o.names.length > NAMES_MAX || !o.names.every((n) => typeof n === 'string' && guestNameLength(n) <= GUEST_NAME_MAX)) return null;
  const ids = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string' && ELEMENT_ID_RE.test(x));
  if (!ids(o.added) || !ids(o.changed)) return null;
  if (!o.after || typeof o.after !== 'object' || Array.isArray(o.after)) return null;
  const after: Record<string, string> = {};
  for (const [k, v] of Object.entries(o.after as Record<string, unknown>)) {
    if (!ELEMENT_ID_RE.test(k) || typeof v !== 'string' || !IDENTITY_RE.test(v)) return null;
    after[k] = v;
  }
  if (!o.before || typeof o.before !== 'object' || Array.isArray(o.before)) return null;
  const before: Record<string, WhiteboardElement> = {};
  for (const [k, v] of Object.entries(o.before as Record<string, unknown>)) {
    if (!ELEMENT_ID_RE.test(k) || !v || typeof v !== 'object' || Array.isArray(v)) return null;
    const el = v as WhiteboardElement;
    if (el.id !== k || typeof el.type !== 'string' || typeof el.version !== 'number') return null;
    before[k] = el;
  }
  const added = o.added as string[];
  const changed = o.changed as string[];
  if (![...added, ...changed].every((id) => id in after)) return null;
  if (!changed.every((id) => id in before)) return null;
  return { share: o.share, round: o.round, names: o.names as string[], at: o.at, undoneAt: (o.undoneAt as string | null), added, changed, before, after };
}

/** Every record of a board (any share, any round), oldest first; a bad file is skipped. */
export function listGuestRecords(root: string, slug: string): GuestRecord[] {
  let dir: string;
  try { dir = guestJournalDir(root); } catch { return []; }
  if (!existsSync(dir)) return [];
  const out: GuestRecord[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(`${slug}.`) || !name.endsWith('.json')) continue;
    const m = /^([A-Za-z0-9]{12})\.(\d{1,7})$/.exec(name.slice(slug.length + 1, -'.json'.length));
    if (!m) continue;
    try {
      const file = guestRecordPath(root, slug, m[1], Number(m[2]));
      if (statSync(file).size > GUEST_RECORD_MAX_BYTES) continue;
      const rec = readGuestRecord(JSON.parse(readFileSync(file, 'utf-8')));
      if (rec && rec.share === m[1] && rec.round === Number(m[2])) out.push(rec);
    } catch { /* skipped */ }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at) || a.round - b.round);
}

/** The latest round of one share on a board, or null. */
export function latestGuestRound(root: string, slug: string, share: string): GuestRecord | null {
  let best: GuestRecord | null = null;
  for (const r of listGuestRecords(root, slug)) if (r.share === share && (!best || r.round > best.round)) best = r;
  return best;
}

/** The highest round number a file of this share holds on disk, readable or not (0: none). */
function highestRoundOnDisk(root: string, slug: string, share: string): number {
  let dir: string;
  try { dir = guestJournalDir(root); } catch { return 0; }
  if (!existsSync(dir)) return 0;
  let best = 0;
  const prefix = `${slug}.${share}.`;
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(prefix) || !name.endsWith('.json')) continue;
    const m = /^(\d{1,7})$/.exec(name.slice(prefix.length, -'.json'.length));
    if (m) best = Math.max(best, Number(m[1]));
  }
  return best;
}

/** The record a guest write extends: the open round, or a new one after an undone (or no) round. */
export function openGuestRound(root: string, slug: string, share: string, now: number): GuestRecord {
  const latest = latestGuestRound(root, slug, share);
  const onDisk = highestRoundOnDisk(root, slug, share);
  if (latest && latest.undoneAt === null && latest.round >= onDisk) return structuredClone(latest);
  return {
    share, round: Math.max(latest?.round ?? 0, onDisk) + 1, names: [], at: new Date(now).toISOString(), undoneAt: null,
    added: [], changed: [], before: {}, after: {},
  };
}

/**
 * Fold one guest write into the round (G5). `diskBefore` is the board this write read under the
 * lock; `won` the copies that won. An element whose disk identity is no longer the record's
 * `after[id]` was touched by someone else since: it becomes `changed` with that disk copy as its
 * `before`, so an Undo puts the owner's middle edit back, not the guest's first copy.
 */
export function recordGuestWrite(rec: GuestRecord, diskBefore: ReadonlyMap<string, WhiteboardElement>, won: readonly WhiteboardElement[], name: string | null, now: number): GuestRecord {
  const out = structuredClone(rec);
  if (name && guestNameLength(name) <= GUEST_NAME_MAX && !out.names.includes(name) && out.names.length < NAMES_MAX) out.names.push(name);
  out.at = new Date(now).toISOString();
  const added = new Set(out.added);
  const changed = new Set(out.changed);
  for (const el of won) {
    const disk = diskBefore.get(el.id);
    const known = el.id in out.after;
    if (!disk) {
      if (!known) added.add(el.id);
    } else if (!known || identityKey(disk) !== out.after[el.id]) {
      added.delete(el.id);
      changed.add(el.id);
      out.before[el.id] = structuredClone(disk);
    }
    out.after[el.id] = identityKey(el);
  }
  out.added = [...added];
  out.changed = [...changed];
  return out;
}

/** Write a record atomically (temp + rename), pruning the board's records older than 30 days. */
export function writeGuestRecord(root: string, slug: string, rec: GuestRecord, now: number): void {
  // A record is written only when it reads back (the reader's own checks): a write that would
  // leave an unreadable record would drop its round from Undo and let the next write overwrite it.
  const bytes = JSON.stringify(rec);
  if (Buffer.byteLength(bytes, 'utf-8') > GUEST_RECORD_MAX_BYTES) throw new GuestRecordInvalidError('too large');
  if (!readGuestRecord(JSON.parse(bytes))) throw new GuestRecordInvalidError('off shape');
  const file = guestRecordPath(root, slug, rec.share, rec.round, { create: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, bytes, 'utf-8');
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  for (const old of listGuestRecords(root, slug)) {
    if (now - Date.parse(old.at) <= GUEST_RECORD_KEEP_MS) continue;
    try { rmSync(guestRecordPath(root, slug, old.share, old.round), { force: true }); } catch { /* left */ }
  }
}

/** The rounds "Undo guest changes" may offer: not undone, younger than 30 days. */
export function undoableGuestRounds(root: string, slug: string, now: number): GuestRecord[] {
  return listGuestRecords(root, slug).filter((r) => r.undoneAt === null && now - Date.parse(r.at) <= GUEST_RECORD_KEEP_MS && r.added.length + r.changed.length > 0);
}

/**
 * Undo all of a round IN PLACE on the draft (the quick-edit rule): every element still at a guest
 * identity goes back to its `before` copy, every element guests added is deleted, and an element
 * someone changed since is left and returned in `skipped`. Never touches `guest-text` (G10).
 */
export function undoGuestRound(board: { elements: WhiteboardElement[] }, rec: GuestRecord, now = Date.now()): { written: WhiteboardElement[]; skipped: string[] } {
  return undoQuickEdit(board, rec, now);
}

/** A short plain label of an element for "left as is" lists: its text, or its type. */
export function elementLabel(el: WhiteboardElement | undefined, id: string): string {
  if (!el) return id;
  const text = typeof el.originalText === 'string' && el.originalText ? el.originalText : (typeof el.text === 'string' ? el.text : '');
  const name = typeof el.name === 'string' ? el.name : '';
  const label = (text || name).replace(/\s+/g, ' ').trim();
  return label ? (label.length > 40 ? `${label.slice(0, 39)}…` : label) : el.type;
}
