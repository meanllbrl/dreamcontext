import { useSyncExternalStore } from 'react';

/**
 * Every photo version this window was told, by project and member: the lists that say `hasPhoto`
 * name it (`photoVersion`), and every face reads it here, so one photo has ONE address in the whole
 * window whichever screen draws it. An upload's answer lands here too: every face changes at once.
 */
export type PhotoOf = 'agent' | 'automation';

const versions = new Map<string, string>();
const listeners = new Set<() => void>();
const keyOf = (vault: string | null, of: PhotoOf, slug: string) => `${vault ?? ''}\n${of}\n${slug}`;

/** Take the versions a list (or an upload's answer) carries. An older server sends none. */
export function notePhotoVersions(vault: string | null, of: PhotoOf, rows: ReadonlyArray<{ slug: string; photoVersion?: string | null }>): void {
  let moved = false;
  for (const r of rows) {
    if (r.photoVersion === undefined) continue;
    const k = keyOf(vault, of, r.slug);
    if ((versions.get(k) ?? null) === r.photoVersion) continue;
    if (r.photoVersion === null) versions.delete(k); else versions.set(k, r.photoVersion);
    moved = true;
  }
  if (moved) for (const l of [...listeners]) l();
}

export function photoVersionFor(vault: string | null, of: PhotoOf, slug: string): string | undefined {
  return versions.get(keyOf(vault, of, slug));
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

export function usePhotoVersion(vault: string | null, of: PhotoOf, slug: string): string | undefined {
  const read = () => photoVersionFor(vault, of, slug);
  return useSyncExternalStore(subscribe, read, read);
}
