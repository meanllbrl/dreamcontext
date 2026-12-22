import type { QueryClient } from '@tanstack/react-query';
import { boardDesignOf, type DesignElementLike, type LibraryState, type RawLibrary } from '../lib/whiteboardDesign';
import { librarySignature } from '../components/whiteboard/boardDesign';

/**
 * Design libraries in the app (tasarim-kutuphane, L8), the pure half (no React: root vitest reads
 * it): each library board a board's design reaches is fetched once through the vault-scoped client
 * (`GET /whiteboards/<lib>/design`: only its theme and master cards) and held under
 * `[LIB_DESIGN_KEY, vault, lib]`. The open board's `/rev` poll carries each library's rev; a rev that
 * differs from the held one refetches that library alone ({@link syncLibraryRevs}), so a library
 * edit lands within one poll and nothing else reloads. The hooks live in `useBoardLibraries.ts`.
 */
export const LIB_DESIGN_KEY = 'wb-lib-design';
export const DESIGN_USERS_KEY = 'wb-design-users';

/** One library as fetched: what the design reads, the rev it was read at, its signature part. */
export interface LibraryRecord {
  rev: string;
  /** The library on its own (its own libraries not linked): what one-level readers draw. */
  state: LibraryState;
  /** As read, for the chain (atomik zincir): `linkLibraries` builds each design with its own libraries. */
  raw: RawLibrary;
  sig: string;
  /** A trashed library: the trash entry "Geri al" restores. */
  trashId?: string;
}

/** The cache key of one library: per vault, so another project's `ui-kit` is never this one. */
export function libraryDesignKey(vault: string | null | undefined, lib: string): readonly unknown[] {
  return [LIB_DESIGN_KEY, vault ?? '', lib];
}

export interface DesignAnswer {
  name?: unknown;
  rev?: unknown;
  elements?: unknown;
  state?: unknown;
  trashId?: unknown;
  corrupt?: unknown;
}

/** One library's record from the `/design` answer (a 404 names why it cannot be drawn). */
export function libraryRecordOf(lib: string, status: number, data: DesignAnswer): LibraryRecord {
  if (status === 200 && Array.isArray(data.elements)) {
    const elements = data.elements as DesignElementLike[];
    const name = typeof data.name === 'string' && data.name ? data.name : lib;
    const state: LibraryState = { slug: lib, name, state: 'ok', design: boardDesignOf(elements, null, lib) };
    return { rev: typeof data.rev === 'string' ? data.rev : '', state, raw: { slug: lib, name, state: 'ok', elements }, sig: librarySignature(state, elements) };
  }
  if (status === 404) {
    if (data.state === 'trashed') {
      const state: LibraryState = { slug: lib, state: 'trashed' };
      return { rev: 'trashed', state, raw: state, sig: librarySignature(state), ...(typeof data.trashId === 'string' ? { trashId: data.trashId } : {}) };
    }
    if (data.corrupt === true) {
      const state: LibraryState = { slug: lib, state: 'corrupt' };
      return { rev: typeof data.rev === 'string' ? data.rev : 'corrupt', state, raw: state, sig: librarySignature(state) };
    }
    const state: LibraryState = { slug: lib, state: 'missing' };
    return { rev: 'missing', state, raw: state, sig: librarySignature(state) };
  }
  return unreachableRecord(lib);
}

/**
 * A library the app could not fetch (a 5xx, a timeout, a dropped connection): drawn as a box with a
 * retry, never as a blank card. Its empty rev never equals a poll's, so the next poll refetches it.
 */
export function unreachableRecord(lib: string): LibraryRecord {
  const state: LibraryState = { slug: lib, state: 'unreachable' };
  return { rev: '', state, raw: state, sig: librarySignature(state) };
}

/**
 * The poll's library revs: each held library whose rev moved is refetched, and so is one the poll
 * names with nothing held (so no failure can leave a library unfetched); a library whose fetch is
 * still running is left alone (no double fetch at open; a later poll catches it). A library the board no longer names
 * is left to the cache. Returns the slugs it refetched.
 */
export function syncLibraryRevs(qc: QueryClient, vault: string | null | undefined, libs: Record<string, string> | undefined): string[] {
  if (!libs) return [];
  const moved: string[] = [];
  for (const [lib, rev] of Object.entries(libs)) {
    const key = libraryDesignKey(vault, lib);
    const held = qc.getQueryData<LibraryRecord>(key);
    const idle = qc.getQueryState(key)?.fetchStatus !== 'fetching';
    if (idle && (!held || held.rev !== rev)) {
      moved.push(lib);
      void qc.invalidateQueries({ queryKey: libraryDesignKey(vault, lib), exact: true });
    }
  }
  return moved;
}

/**
 * Fills a library count line: `{boards}`/`{cards}` take the numbers (Turkish needs no plural),
 * `{boardsN}`/`{cardsN}` the counted phrase ("1 board", "9 copies"; the `.one` key for one).
 */
export function fillLibraryCounts(text: string, tr: (key: string) => string, boards: number, cards: number): string {
  const phrase = (key: string, n: number) => tr(n === 1 ? `${key}.one` : key).replace('{n}', String(n));
  return text
    .replace('{boardsN}', phrase('whiteboard.design.lib.boards', boards))
    .replace('{cardsN}', phrase('whiteboard.design.lib.copies', cards))
    .replace('{boards}', String(boards))
    .replace('{cards}', String(cards));
}

/** The trash entry a trashed library's "Geri al" restores, from the held record. */
export function libraryTrashId(qc: QueryClient, vault: string | null | undefined, lib: string): string | undefined {
  return qc.getQueryData<LibraryRecord>(libraryDesignKey(vault, lib))?.trashId;
}

/** One board drawing a library's masters (`GET /whiteboards/<lib>/design-users`). */
export interface DesignUser { slug: string; name: string; cards: number }
/** `theme`: the boards taking their themes from this one (T1); absent from an older server. */
export interface DesignUsers { masters: Record<string, DesignUser[]>; boards: DesignUser[]; theme?: DesignUser[] }

/** "2 panoda · 9 kopya": the boards and copies of one master's users. */
export function usersCount(rows: readonly DesignUser[] | undefined): { boards: number; cards: number } {
  return { boards: rows?.length ?? 0, cards: (rows ?? []).reduce((n, r) => n + r.cards, 0) };
}

// The master a library link asked to show: taken once by that board's open (its fit goes there).
const pendingFocus = new Map<string, string>();

/** Open `slug` at master `name`: the next open of that board in this vault scrolls to it. */
export function focusMasterOnOpen(vault: string | null | undefined, slug: string, name: string): void {
  pendingFocus.set(`${vault ?? ''}\n${slug}`, name);
}

/** The master to show on this open of `slug`, once. */
export function takeMasterFocus(vault: string | null | undefined, slug: string): string | null {
  const key = `${vault ?? ''}\n${slug}`;
  const name = pendingFocus.get(key) ?? null;
  pendingFocus.delete(key);
  return name;
}
