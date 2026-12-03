/**
 * Design libraries (tasarim-kutuphane): a board's master used by instances on OTHER boards of the
 * same vault (`ui-kit/nav-bar`). This file is the one place the CLI and the server READ a library
 * board: every read goes through `readWhiteboard` (the slug rule, lstat on every hop, realpath
 * inside `whiteboards/`), so a symlinked library folder is a missing library, never followed.
 *
 * Atomik zincir: a library may itself use libraries (Tokens -> Atoms -> Molecules -> Organisms ->
 * screens). Every board reached at any depth is read once and linked by `linkLibraries`; only a
 * cycle stops the walk, never a depth.
 */

import {
  boardDesignOf,
  designElementsOf,
  designRoleOf,
  libraryRefs,
  linkLibraries,
  mastersReaching,
  unreadLibraries,
  type BoardDesign,
  type DesignElementLike,
  type LibraryState,
  type RawLibrary,
} from './design.js';
import { WhiteboardCorruptError, WhiteboardNotFoundError } from './errors.js';
import { boardDesignRefs, boardName, readWhiteboard, trashedEntryOf } from './store.js';
import type { Whiteboard } from './format.js';

/** One board as a library reads it: its design elements (frontmatter source included), or why not. */
function readRaw(root: string, slug: string): RawLibrary {
  try {
    const { board } = readWhiteboard(root, slug);
    return { slug, name: boardName(board, slug), state: 'ok', elements: designElementsOf(board) };
  } catch (err) {
    if (err instanceof WhiteboardCorruptError) return { slug, state: 'corrupt' };
    if (err instanceof WhiteboardNotFoundError) return { slug, state: trashedEntryOf(root, slug) ? 'trashed' : 'missing' };
    throw err;
  }
}

/** Every board reached from `top` at any depth, read once each. */
function readChain(root: string, top: Iterable<string>, self: string | null): Map<string, RawLibrary> {
  const raw = new Map<string, RawLibrary>();
  const start = [...top];
  for (let next = unreadLibraries(raw, start, self); next.length; next = unreadLibraries(raw, start, self)) {
    for (const s of next) raw.set(s, readRaw(root, s));
  }
  return raw;
}

/** One library board's state as the using board sees it (L3), with its own libraries linked. */
export function loadLibrary(root: string, slug: string): LibraryState {
  const raw = readChain(root, [slug], null);
  return linkLibraries(raw, [slug], null).get(slug) ?? { slug, state: 'missing' };
}

/** Every library a board's elements reference, at any depth, flat by slug (atomik zincir). */
export function loadLibraries(root: string, elements: readonly DesignElementLike[], self: string): Map<string, LibraryState> {
  const top = libraryRefs(elements, self);
  return linkLibraries(readChain(root, top, self), top, self);
}

/** A board's design with the libraries it reaches attached (its frontmatter theme source included). */
export function designWithLibraries(root: string, board: Whiteboard, slug: string): BoardDesign {
  const elements = designElementsOf(board);
  return boardDesignOf(elements, loadLibraries(root, elements, slug), slug);
}

/** Every board a board reaches as libraries, at any depth (atomik zincir): their slugs. */
export function libraryClosure(root: string, slug: string): Set<string> {
  const raw = readChain(root, [slug], null);
  const out = new Set(raw.keys());
  out.delete(slug);
  return out;
}

/**
 * Would `slug` naming `libs` close a cycle (atomik zincir)? The libs that already reach `slug`,
 * at any depth (a library chain goes one way). Empty = no cycle.
 */
export function cyclingLibraries(root: string, slug: string, libs: Iterable<string>): string[] {
  const out: string[] = [];
  for (const lib of new Set(libs)) {
    if (lib === slug) continue;
    const raw = readChain(root, [lib], null);
    if (raw.has(slug)) out.push(lib);
  }
  return out.sort();
}

export interface LibraryUser {
  slug: string;
  name: string;
  /** How many of that board's instances draw it (directly or through a nesting master). */
  cards: number;
}

export interface LibraryUsers {
  /** Per library master: the boards whose instances draw it, most cards first. */
  masters: Record<string, LibraryUser[]>;
  /** Every board using any master of the library, or taking its themes from it (T1). */
  boards: LibraryUser[];
  /** The boards whose themes come from this one (T1); `cards`: their design cards drawn in it. */
  theme: LibraryUser[];
}

/**
 * Who uses library `lib` (D8, D14): from every board's cached refs. A board's instance drawing
 * `ui-kit/nav-bar` also counts for every ui-kit master nav-bar nests (inside the library).
 */
export function libraryUsers(root: string, lib: string, libDesign?: BoardDesign | null): LibraryUsers {
  const design = libDesign === undefined ? (() => { const s = loadLibrary(root, lib); return s.state === 'ok' ? s.design : null; })() : libDesign;
  const prefix = `${lib}/`;
  const all = boardDesignRefs(root).filter((b) => b.slug !== lib);
  const users = all.filter((b) => Object.keys(b.refs).some((k) => k.startsWith(prefix)));
  const theme = all.filter((b) => b.themeFrom?.slug === lib).map((b) => ({ slug: b.slug, name: b.name, cards: b.themeFrom!.cards }))
    .sort((a, b) => b.cards - a.cards || a.slug.localeCompare(b.slug));
  const names = new Set<string>(design ? design.masters.keys() : []);
  for (const b of users) for (const k of Object.keys(b.refs)) if (k.startsWith(prefix)) names.add(k.slice(prefix.length));
  const masters: Record<string, LibraryUser[]> = {};
  for (const name of names) {
    // The library masters whose expansion draws `name` (it included).
    const reach = design ? mastersReaching(design, [name]) : new Set([name]);
    const rows: LibraryUser[] = [];
    for (const b of users) {
      const ids = new Set<string>();
      for (const r of reach) for (const id of b.refs[`${prefix}${r}`] ?? []) ids.add(id);
      if (ids.size) rows.push({ slug: b.slug, name: b.name, cards: ids.size });
    }
    if (rows.length) masters[name] = rows.sort((a, b) => b.cards - a.cards || a.slug.localeCompare(b.slug));
  }
  const boards = users.map((b) => {
    const ids = new Set<string>();
    for (const [k, list] of Object.entries(b.refs)) if (k.startsWith(prefix)) for (const id of list) ids.add(id);
    return { slug: b.slug, name: b.name, cards: ids.size };
  });
  // A board taking the theme counts its themed cards (every design card draws in the theme).
  for (const t of theme) {
    const row = boards.find((r) => r.slug === t.slug);
    if (row) row.cards = Math.max(row.cards, t.cards);
    else boards.push({ ...t });
  }
  boards.sort((a, b) => b.cards - a.cards || a.slug.localeCompare(b.slug));
  return { masters, boards, theme };
}

/** What changed on a library, as its users see it. */
export type LibraryChange = { master: string } | { theme: string } | { css: true };

/**
 * Every board a change on `lib` reaches, down the whole chain (atomik zincir): an atom's change
 * reaches the molecules board drawing it, then every board drawing those molecules, and so on; a
 * theme change reaches the boards taking their themes from `lib`, and theirs. Each board once.
 */
export function chainUsers(root: string, lib: string, change: LibraryChange): LibraryUser[] {
  const out = new Map<string, LibraryUser>();
  const done = new Set<string>([lib]);
  const queue: { lib: string; names: string[] | 'all' | 'theme' }[] = [{ lib, names: 'theme' in change ? 'theme' : 'master' in change ? [change.master] : 'all' }];
  while (queue.length) {
    const step = queue.shift()!;
    const users = libraryUsers(root, step.lib);
    const rows = step.names === 'theme' ? users.theme
      : step.names === 'all' ? users.boards
      : [...new Map(step.names.flatMap((n) => users.masters[n] ?? []).map((r) => [r.slug, r])).values()];
    for (const r of rows) {
      const had = out.get(r.slug);
      out.set(r.slug, had ? { ...had, cards: Math.max(had.cards, r.cards) } : r);
      if (done.has(r.slug)) continue;
      done.add(r.slug);
      if (step.names === 'theme') { queue.push({ lib: r.slug, names: 'theme' }); continue; }
      // The user's own masters that draw what changed: its users see them change in turn.
      let design: BoardDesign;
      try { design = boardDesignOf(designElementsOf(readWhiteboard(root, r.slug).board), null, r.slug); } catch { continue; }
      const L = step.names === 'all' ? loadLibrary(root, step.lib) : null;
      const seeds = (step.names === 'all' ? (L?.state === 'ok' ? [...L.design.masters.keys()] : []) : step.names).map((n) => `${step.lib}/${n}`);
      const names = [...mastersReaching(design, seeds)].filter((n) => !n.includes('/') && design.masters.has(n));
      if (names.length) queue.push({ lib: r.slug, names });
    }
  }
  return [...out.values()].sort((a, b) => b.cards - a.cards || a.slug.localeCompare(b.slug));
}

/** "2 boards, 9 cards: Calendar design (7), Onboarding design (2)", or null when nobody uses it. */
export function reachLine(rows: readonly LibraryUser[]): string | null {
  if (rows.length === 0) return null;
  const cards = rows.reduce((n, r) => n + r.cards, 0);
  return `${rows.length} board${rows.length === 1 ? '' : 's'}, ${cards} card${cards === 1 ? '' : 's'}: ${rows.map((r) => `${r.name} (${r.cards})`).join(', ')}`;
}

/** The master cards of a removal that other boards use as a library (D9), with their users. */
export function usedLibraryMasters(root: string, slug: string, board: Whiteboard, removedIds: readonly string[]): { master: string; users: LibraryUser[] }[] {
  const removed = new Set(removedIds);
  const names: string[] = [];
  for (const el of board.elements) {
    if (!removed.has(el.id) || el.isDeleted === true || designRoleOf(el) !== 'master') continue;
    const name = ((el.customData as { dc: { master: { name: string } } }).dc.master.name);
    names.push(name);
  }
  if (!names.length) return [];
  // A twin left behind keeps the name alive: only a name that leaves the board breaks its users.
  const after = boardDesignOf(board.elements.filter((e) => !removed.has(e.id)), null, slug);
  const gone = names.filter((n) => !after.masters.has(n));
  if (!gone.length) return [];
  const users = libraryUsers(root, slug, boardDesignOf(board.elements, null, slug));
  return gone.filter((n) => users.masters[n]?.length).map((n) => ({ master: n, users: users.masters[n] }));
}
