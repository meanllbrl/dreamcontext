import { isMacPhoneSurface } from './phoneSurface';

/**
 * The phone's last known screen (telefon-app-acilis-hiz): the chat list and the Apps list are kept
 * on the phone as the Mac last answered them, so a cold open of the installed app draws them at
 * once (as Telegram's mini app does) and the Mac's answer refreshes them behind. Only the phone
 * surface keeps them; the Mac's own windows read their local server and never need it.
 *
 * Read as React Query `initialData` with `initialDataUpdatedAt: 0`: the copy is drawn, counts as
 * stale, and the query asks the Mac at once. Failing storage (private mode, quota) is silent: the
 * page then waits for the Mac exactly as before.
 */

const PREFIX = 'dc-phone-last:';
/** One kept answer at most this big; a larger one is not kept (the old copy is dropped). */
export const LAST_KNOWN_MAX_CHARS = 400_000;
/** A copy older than this is not drawn: a week-old list is more wrong than a wait. */
export const LAST_KNOWN_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

interface Kept<T> { at: number; data: T }

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** What was last written per key this page: an equal answer is not written again (polls every few seconds). */
const written = new Map<string, string>();

function storage(): StorageLike | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

/** The kept answer for `key`, or undefined (none, too old, unreadable, or not the phone surface). */
export function readLastKnown<T>(key: string, o: { now?: number; store?: StorageLike | null; phone?: boolean } = {}): T | undefined {
  if (!(o.phone ?? isMacPhoneSurface())) return undefined;
  const s = o.store === undefined ? storage() : o.store;
  if (!s) return undefined;
  try {
    const raw = s.getItem(PREFIX + key);
    if (!raw) return undefined;
    const kept = JSON.parse(raw) as Kept<T>;
    if (!kept || typeof kept.at !== 'number' || kept.data === undefined) return undefined;
    if ((o.now ?? Date.now()) - kept.at > LAST_KNOWN_MAX_AGE_MS) return undefined;
    return kept.data;
  } catch { return undefined; }
}

/** Keep the Mac's answer for `key` (phone surface only). */
export function writeLastKnown(key: string, data: unknown, o: { now?: number; store?: StorageLike | null; phone?: boolean } = {}): void {
  if (!(o.phone ?? isMacPhoneSurface())) return;
  const s = o.store === undefined ? storage() : o.store;
  if (!s) return;
  try {
    const body = JSON.stringify(data);
    if (body === undefined) return;
    if (body.length > LAST_KNOWN_MAX_CHARS) { written.delete(key); s.removeItem(PREFIX + key); return; }
    if (written.get(key) === body && o.store === undefined) return;
    try {
      s.setItem(PREFIX + key, `{"at":${o.now ?? Date.now()},"data":${body}}`);
      if (o.store === undefined) written.set(key, body);
    } catch {
      // Quota or private mode: never leave an older copy to be drawn as if it were the last one.
      written.delete(key);
      try { s.removeItem(PREFIX + key); } catch { /* nothing kept either way */ }
    }
  } catch { /* unserialisable: the next open waits for the Mac */ }
}

/** Drop every kept copy: the Mac refused this phone (401/403), so nothing of its owner's stays drawn. */
export function clearLastKnown(o: { store?: (StorageLike & Pick<Storage, 'length' | 'key'>) | null } = {}): void {
  written.clear();
  const s = (o.store === undefined ? storage() : o.store) as (StorageLike & Pick<Storage, 'length' | 'key'>) | null;
  if (!s) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < s.length; i++) { const k = s.key(i); if (k?.startsWith(PREFIX)) keys.push(k); }
    for (const k of keys) s.removeItem(k);
  } catch { /* storage gone: nothing to clear */ }
}

/**
 * The React Query options that draw the kept copy first and keep each new answer. `fetch` is the
 * query's own function; its answer is kept and returned unchanged.
 */
export function lastKnownQuery<T>(key: string, fetch: () => Promise<T>): {
  queryFn: () => Promise<T>; initialData: () => T | undefined; initialDataUpdatedAt: number;
} {
  return {
    queryFn: async () => {
      try {
        const data = await fetch();
        writeLastKnown(key, data);
        return data;
      } catch (e) {
        const status = (e as { status?: unknown } | null)?.status;
        if (status === 401 || status === 403) clearLastKnown();
        throw e;
      }
    },
    // A function: React Query reads it once, when the query is made, never on every render.
    initialData: () => readLastKnown<T>(key),
    initialDataUpdatedAt: 0,
  };
}
