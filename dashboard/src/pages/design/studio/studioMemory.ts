/**
 * Where the owner was in Studio, per project, kept while the app runs: the view he had open and the
 * Library's tab, search, filters and scroll. A module-level map, not component state, so it outlives
 * the page (another top tab and back), the Library's remount (back from an asset, the breadcrumb)
 * and a project switch.
 */
export interface LibraryMemory {
  q: string; openOnly: boolean; fresh: boolean; waiting: boolean; date: string; area: string; scroll: number;
}

interface Place { view: string | null; libs: Map<string, LibraryMemory> }

const places = new Map<string, Place>();
const placeOf = (vault: string | null | undefined): Place => {
  const k = vault ?? '';
  let p = places.get(k);
  if (!p) { p = { view: null, libs: new Map() }; places.set(k, p); }
  return p;
};

/** One Library page: its kind chip and an open folder are its identity. */
export const libraryKey = (filter: string, folder: string | null | undefined): string => `${filter}:${folder ?? ''}`;

export const rememberView = (vault: string | null | undefined, id: string): void => { placeOf(vault).view = id; };
export const recallView = (vault: string | null | undefined): string | null => placeOf(vault).view;
export const rememberLibrary = (vault: string | null | undefined, key: string, m: LibraryMemory): void => { placeOf(vault).libs.set(key, m); };
export const recallLibrary = (vault: string | null | undefined, key: string): LibraryMemory | null => placeOf(vault).libs.get(key) ?? null;
