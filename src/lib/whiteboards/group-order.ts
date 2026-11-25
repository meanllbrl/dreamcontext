import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireFileLockWithin, releaseFileLock } from '../file-lock.js';
import { ensureWhiteboardsDir, whiteboardsDir } from './store.js';
import { FOLDER_SEP, foldGroup, parseGroupInput, readGroup } from './validate.js';
import { WhiteboardLockError, WhiteboardValidationError } from './errors.js';

/**
 * The order of the board explorer's groups (owner, 2026-11-04: "can I reorder the groups by
 * drag and drop?"). A group itself is derived from the boards' frontmatter, so it has no file
 * of its own; its PLACE lives here, in `whiteboards/.groups.json`, beside the boards, and
 * syncs with the brain the same way they do. The dot keeps it out of the board list.
 *
 * Shape: `{ "order": ["Tilki", "Ops"], "empty": ["Ops/Ideas"] }`. Names are matched by
 * {@link foldGroup}; a group not listed sorts after the listed ones, by name. An entry no board
 * carries is harmless and is dropped by the next reorder (the dashboard sends the whole order it
 * shows). `empty` holds the folders the owner made that no board carries yet (whiteboard Tur 2:
 * they used to live in one Mac's prefs; here they sync to teammates); written only when there
 * is one, so an old file stays byte-identical.
 *
 * A two-sided edit is merged by {@link mergeGroupOrderJson} (semantic-merge.ts), never handed
 * to an agent: the order is a preference, not prose.
 */
export const GROUP_ORDER_FILE = '.groups.json';
/** More groups than any explorer shows; a bigger list is cut, never refused on read. */
export const GROUP_ORDER_MAX = 500;

const LOCK_WAIT_MS = 5_000;
const LOCK_STALE_MS = 30_000;

/** Valid names, one per fold, first spelling wins, at most {@link GROUP_ORDER_MAX}. */
function cleanOrder(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of raw) {
    const name = readGroup(x);
    if (name === null) continue;
    const key = foldGroup(name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= GROUP_ORDER_MAX) break;
  }
  return out;
}

/** The whole file: the order and the empty folders. */
export interface GroupsFile {
  order: string[];
  empty: string[];
}

/** The file inside its text; anything unreadable is empty. */
export function parseGroupsFile(text: string): GroupsFile {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { order: [], empty: [] };
    const r = parsed as Record<string, unknown>;
    return { order: cleanOrder(r.order), empty: cleanOrder(r.empty) };
  } catch {
    return { order: [], empty: [] };
  }
}

/** The order inside a file's text; anything unreadable is the empty order. */
export function parseGroupOrder(text: string): string[] {
  return parseGroupsFile(text).order;
}

export function serializeGroupOrder(order: readonly string[], empty: readonly string[] = []): string {
  return `${JSON.stringify(empty.length > 0 ? { order, empty } : { order }, null, 2)}\n`;
}

function orderFile(root: string): string {
  return join(whiteboardsDir(root), GROUP_ORDER_FILE);
}

/** The stored file. A missing, broken or symlinked file reads as empty (never followed). */
export function readGroupsFile(root: string): GroupsFile {
  const file = orderFile(root);
  try {
    const st = lstatSync(whiteboardsDir(root));
    if (!st.isDirectory()) return { order: [], empty: [] };
    const f = lstatSync(file);
    if (!f.isFile()) return { order: [], empty: [] };
    return parseGroupsFile(readFileSync(file, 'utf-8'));
  } catch {
    return { order: [], empty: [] };
  }
}

/** The stored order. */
export function readGroupOrder(root: string): string[] {
  return readGroupsFile(root).order;
}

async function withOrderLock(root: string, fn: (current: GroupsFile) => GroupsFile | null): Promise<GroupsFile> {
  const base = ensureWhiteboardsDir(root);
  const file = join(base, GROUP_ORDER_FILE);
  try {
    if (lstatSync(file).isSymbolicLink()) throw new WhiteboardValidationError(`whiteboards/${GROUP_ORDER_FILE} is a symlink; refusing to write through it`);
  } catch (err) {
    if (err instanceof WhiteboardValidationError) throw err;
  }
  const lockPath = join(base, '.locks', 'groups-order.lock');
  const held = await acquireFileLockWithin(lockPath, { waitMs: LOCK_WAIT_MS, staleMs: LOCK_STALE_MS });
  if (!held) throw new WhiteboardLockError('the group order is busy (another write holds its lock); try again');
  try {
    const current = readGroupsFile(root);
    const next = fn(current);
    if (next === null) return current;
    const out = serializeGroupOrder(next.order, next.empty);
    let before: string | null = null;
    try { before = readFileSync(file, 'utf-8'); } catch { /* not there yet */ }
    if (before === out) return next;
    const tmp = join(base, `${GROUP_ORDER_FILE}.${process.pid}.${Date.now()}.tmp`);
    try {
      writeFileSync(tmp, out, 'utf-8');
      renameSync(tmp, file);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
    return next;
  } finally {
    releaseFileLock(lockPath);
  }
}

/**
 * Replace the order (the dashboard's PUT). Every entry must be a valid group name: a bad one
 * is refused, never quietly dropped. Duplicates by fold keep the first.
 */
export async function writeGroupOrder(root: string, order: unknown): Promise<string[]> {
  if (!Array.isArray(order)) throw new WhiteboardValidationError('send {order}: the group names, top first');
  if (order.length > GROUP_ORDER_MAX) throw new WhiteboardValidationError(`at most ${GROUP_ORDER_MAX} groups`);
  const names = order.map((x) => {
    if (typeof x !== 'string') throw new WhiteboardValidationError('every entry of order is a group name');
    return parseGroupInput(x) as string;
  });
  const clean = cleanOrder(names);
  return (await withOrderLock(root, (cur) => ({ order: clean, empty: cur.empty }))).order;
}

/**
 * Make an empty folder (`add`), or forget one and every empty folder inside it (`remove`). A
 * name already there (by fold) is not added twice. Returns the empty folders now stored.
 */
export async function editEmptyFolders(root: string, edit: { add?: unknown; remove?: unknown }): Promise<string[]> {
  const add = edit.add === undefined ? null : parseGroupInput(edit.add);
  const remove = edit.remove === undefined ? null : parseGroupInput(edit.remove);
  if (add === null && remove === null) throw new WhiteboardValidationError('send {add} or {remove}: a folder path');
  return (await withOrderLock(root, (cur) => {
    let empty = cur.empty;
    if (remove !== null) empty = empty.filter((g) => !underKey(g, foldGroup(remove)));
    if (add !== null && !empty.some((g) => foldGroup(g) === foldGroup(add))) {
      if (empty.length >= GROUP_ORDER_MAX) throw new WhiteboardValidationError(`at most ${GROUP_ORDER_MAX} empty folders`);
      empty = [...empty, add];
    }
    return empty.length === cur.empty.length && empty.every((g, i) => g === cur.empty[i]) ? null : { order: cur.order, empty };
  })).empty;
}

/** Is `name` the folder `key` (folded) or one of its sub-folders? */
function underKey(name: string, key: string): boolean {
  const g = foldGroup(name);
  return g === key || g.startsWith(`${key}${FOLDER_SEP}`);
}

/**
 * Where a listed folder `g` goes when the folder `from` (at `depth`) is renamed or moved to `to`,
 * or deleted (`to: null`: its contents come out one level, into the folder it sat in; the
 * folder itself leaves). Mirrors `movedFolderPath` in the dashboard's explorerLogic.ts.
 */
function movedEntry(g: string, from: string, to: string | null): string | null {
  const fromParts = from.split(FOLDER_SEP);
  const rest = g.split(FOLDER_SEP).slice(fromParts.length);
  if (to !== null) return [to, ...rest].join(FOLDER_SEP);
  return rest.length > 0 ? [...fromParts.slice(0, -1), ...rest].join(FOLDER_SEP) : null;
}

/** One list after a rename: an entry folding onto one already listed outside the moved folder gives way. */
function renameList(current: string[], key: string, from: string, to: string | null): string[] {
  const kept = new Set(current.filter((g) => !underKey(g, key)).map(foldGroup));
  const next: string[] = [];
  for (const g of current) {
    if (!underKey(g, key)) { next.push(g); continue; }
    const moved = movedEntry(g, from, to);
    if (moved !== null && !kept.has(foldGroup(moved))) next.push(moved);
  }
  return cleanOrder(next);
}

/**
 * A folder renamed or moved keeps its place, and so do its sub-folders ("Pazarlama/Reklamlar"
 * follows "Pazarlama" -> "Marketing"); its empty folders move with it. A deleted folder
 * (`to: null`) leaves both lists; its sub-folders keep their place one level up. If a new name
 * folds onto a folder already listed, that one keeps its place and the old entry goes. No file,
 * or nothing listed: nothing written.
 */
export async function renameInGroupOrder(root: string, from: string, to: string | null): Promise<void> {
  const key = foldGroup(from);
  const listed = (f: GroupsFile) => f.order.some((g) => underKey(g, key)) || f.empty.some((g) => underKey(g, key));
  if (!listed(readGroupsFile(root))) return;
  await withOrderLock(root, (current) => {
    if (!listed(current)) return null;
    return { order: renameList(current.order, key, from, to), empty: renameList(current.empty, key, from, to) };
  });
}

/**
 * Two machines reordered at once: ours wins where both list a group; a group only theirs
 * added since the base is kept, right after the group it followed there (or at the top);
 * a group either side dropped since the base stays dropped.
 */
export function mergeGroupOrderJson(base: string, ours: string, theirs: string): string {
  const B = parseGroupsFile(base);
  const O = parseGroupsFile(ours);
  const T = parseGroupsFile(theirs);
  return serializeGroupOrder(mergeOrder(B.order, O.order, T.order), mergeOrder(B.empty, O.empty, T.empty));
}

/** One list's three-way merge (the rule above). */
function mergeOrder(base: string[], o: string[], t: string[]): string[] {
  const b = new Set(base.map(foldGroup));
  const tKeys = new Set(t.map(foldGroup));
  const result = o.filter((g) => !b.has(foldGroup(g)) || tKeys.has(foldGroup(g)));
  const has = (k: string) => result.some((g) => foldGroup(g) === k);
  for (let i = 0; i < t.length; i++) {
    const k = foldGroup(t[i]);
    if (has(k) || b.has(k)) continue;
    // After the nearest group above it there that we also have; none above = the top.
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const idx = result.findIndex((g) => foldGroup(g) === foldGroup(t[j]));
      if (idx >= 0) { at = idx + 1; break; }
    }
    result.splice(at, 0, t[i]);
  }
  return cleanOrder(result);
}
