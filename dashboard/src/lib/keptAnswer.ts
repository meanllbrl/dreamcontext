/**
 * A server answer that seldom changes, kept in this window's storage so a screen gated on it
 * draws at once and the live answer replaces it behind (masaustu-proje-hiz, owner 2026-12-08:
 * opening a project waited on "Loading project…" then "Checking agent capabilities…", each a
 * full server round trip that took seconds while the server was busy).
 *
 * Read as React Query `initialData` with `initialDataUpdatedAt: 0`: drawn, counted stale, asked
 * again at once. Failing storage is silent: the screen then waits as before.
 */

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

const PREFIX = 'dreamcontext:kept:';

/** The agent prerequisite probe (`GET /api/agent/capabilities`): one machine-wide answer. */
export const CAPS_KEPT_KEY = 'agent-capabilities';

function storage(): StorageLike | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

export function readKept<T>(key: string, store: StorageLike | null = storage()): T | undefined {
  if (!store) return undefined;
  try {
    const raw = store.getItem(PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch { return undefined; }
}

export function keep(key: string, data: unknown, store: StorageLike | null = storage()): void {
  if (!store || data === undefined) return;
  try { store.setItem(PREFIX + key, JSON.stringify(data)); } catch { /* quota or private mode */ }
}

/** The query options that draw the kept copy first and keep each new answer. */
export function keptQuery<T>(key: string, fetch: () => Promise<T>): {
  queryFn: () => Promise<T>; initialData: () => T | undefined; initialDataUpdatedAt: number;
} {
  return {
    queryFn: async () => { const data = await fetch(); keep(key, data); return data; },
    initialData: () => readKept<T>(key),
    initialDataUpdatedAt: 0,
  };
}
