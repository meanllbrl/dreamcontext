/**
 * What the window keeps of the chats it saw (super/superKept.ts: records, transcript tails).
 *
 * On the desktop it lives in this window's memory only: the app opens every launch on a new
 * origin, so a stored copy would start empty and stay on disk forever. On the PHONE (Mac mode,
 * a fixed address) it is also written to IndexedDB and read back at boot, beside the first render:
 * iOS reloads the page on many reconnects, and a phone that kept nothing had to wait for five
 * answers in a row from a busy Mac before any line showed (owner 2026-12-09: "mesaj geçmişleri
 * hatırlanmalı ve 1 saniyeden kısa sürede açılıyor olmalı"). IndexedDB, not localStorage: the
 * tails are large and localStorage's ~5 MB is shared with every other kept answer.
 *
 * Bounded by bytes, oldest write out first, so it never grows past `BUDGET_BYTES`; and by age:
 * a copy not written for `MAX_AGE_MS` is dropped when the phone opens, so chats he no longer
 * opens stop taking the room of the ones he does.
 */
import { useSyncExternalStore } from 'react';
import { isPhoneSurface } from './phoneSurface';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

const DB = 'dc-phone-keep';
const STORE = 'kv';
/** What the phone keeps in all: a few dozen chats' tails. */
export const BUDGET_BYTES = 6_000_000;
/** A kept copy nobody wrote for this long is stale: the phone drops it when it opens. */
export const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** The first render never waits longer than this for the store (a stuck IndexedDB). */
const HYDRATE_WAIT_MS = 600;

interface Entry { v: string; at: number }
const memory = new Map<string, Entry>();
let db: IDBDatabase | null = null;
let size = 0;
let clock = 0;

function stamp(): number { clock = Math.max(clock + 1, Date.now()); return clock; }

function open(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
}

/** A stored copy too old to keep (a pinned picture never is). */
export function isStaleKept(key: string, at: number, now = Date.now()): boolean {
  return !key.startsWith(PINNED_PREFIX) && now - at > MAX_AGE_MS;
}

/** Keys read back stale: deleted from the database once it is open. */
const stale: string[] = [];

/** Reads the store into memory (`range`: only those keys; a key already in memory is skipped). */
function readAll(d: IDBDatabase, range?: IDBKeyRange): Promise<void> {
  return new Promise((resolve) => {
    try {
      const req = d.transaction(STORE, 'readonly').objectStore(STORE).openCursor(range);
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) { resolve(); return; }
        const e = cur.value as Partial<Entry> | undefined;
        const k = String(cur.key);
        // A write made since the page started is newer than the stored copy.
        if (e && typeof e.at === 'number' && !memory.has(k) && isStaleKept(k, e.at)) stale.push(k);
        else if (e && typeof e.v === 'string' && typeof e.at === 'number' && !memory.has(k)) {
          memory.set(k, { v: e.v, at: e.at });
          size += k.length + e.v.length;
          clock = Math.max(clock, e.at);
        }
        cur.continue();
      };
      req.onerror = () => resolve();
    } catch { resolve(); }
  });
}

/** Writes made while the store was still opening (the first render does not wait past
 *  `HYDRATE_WAIT_MS`): saved once it opens, so a reload soon after still finds them. */
const early = new Map<string, Entry | null>();
let opening = false;

function write(k: string, e: Entry | null): void {
  if (!db) { if (opening) early.set(k, e); return; }
  try {
    const s = db.transaction(STORE, 'readwrite').objectStore(STORE);
    if (e) s.put(e, k); else s.delete(k);
  } catch { /* quota or a closed store: memory still has it */ }
}

/** Keys never trimmed: the kept avatar pictures (keptPictures.ts), written once and then only
 *  read, so by age they would always go first; they are bounded by the identities (one small
 *  picture per Super and member), never by how much he opens. */
export const PINNED_PREFIX = 'dc.phone.pic.';

/** Oldest writes out until the kept bytes fit the budget again; a pinned key never. */
function trim(): void {
  if (size <= BUDGET_BYTES) return;
  const oldest = [...memory.entries()].filter(([k]) => !k.startsWith(PINNED_PREFIX)).sort((a, b) => a[1].at - b[1].at);
  for (const [k, e] of oldest) {
    if (size <= BUDGET_BYTES) break;
    memory.delete(k);
    size -= k.length + e.v.length;
    write(k, null);
  }
}

let hydrating: Promise<void> | null = null;

/**
 * What was read back, as a version: 0 until the first read lands, then one more per stage (the
 * pictures first, then the rest). The first frame no longer waits for IndexedDB (telefon-kucuk-
 * paket, root 2): what reads a kept copy once at mount (an avatar's picture) reads it again when
 * this moves; what reads it later (a chat's history) awaits `phoneKeepPending()` first.
 */
let version = 0;
const listeners = new Set<() => void>();
function bump(): void { version += 1; for (const l of [...listeners]) l(); }
export function phoneKeepVersion(): number { return version; }
export function subscribePhoneKeep(l: () => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; }
/** {@link phoneKeepVersion}, subscribed. */
export function usePhoneKeepVersion(): number {
  return useSyncExternalStore(subscribePhoneKeep, phoneKeepVersion, phoneKeepVersion);
}

/** True once the boot read has settled (or gave up), and while none was started. */
let settled = true;

/** The boot read still running: a promise that settles once the kept chats are in memory (or the
 *  read gave up, `HYDRATE_WAIT_MS`). Null when there is nothing to wait for (the desktop, no read
 *  started, or already settled), so a caller stays synchronous then. */
export function phoneKeepPending(): Promise<void> | null {
  return settled ? null : hydrating;
}

/** The pinned pictures' keys: read before the chat tails, so the home's avatars land first. */
const pinnedRange = (): IDBKeyRange | undefined => {
  try { return IDBKeyRange.bound(PINNED_PREFIX, `${PINNED_PREFIX}\uffff`); } catch { return undefined; }
};

/** Reads the phone's kept chats into memory, pictures first. Started once at boot, NOT awaited by
 *  the first render; a no-op on the desktop, and its promise never longer than `HYDRATE_WAIT_MS`. */
export function hydratePhoneKeep(): Promise<void> {
  if (hydrating) return hydrating;
  if (typeof indexedDB === 'undefined' || !isPhoneSurface()) { hydrating = Promise.resolve(); return hydrating; }
  opening = true;
  settled = false;
  const work = open().then(async (d) => {
    if (d) {
      const pics = pinnedRange();
      if (pics) { await readAll(d, pics); bump(); }
      await readAll(d);
      db = d;
      for (const [k, e] of early) write(k, e);
      for (const k of stale.splice(0)) if (!memory.has(k)) write(k, null);
      trim();
    }
    opening = false;
    early.clear();
    bump();
  });
  hydrating = Promise.race([work, new Promise<void>((r) => setTimeout(r, HYDRATE_WAIT_MS))]).catch(() => undefined)
    .then(() => { settled = true; });
  return hydrating;
}

/** The kept store: this window's memory, written through to IndexedDB on the phone. */
export const phoneKeepStore: StorageLike = {
  getItem: (k) => memory.get(k)?.v ?? null,
  setItem: (k, v) => {
    const prev = memory.get(k);
    if (prev) size -= k.length + prev.v.length;
    const e = { v, at: stamp() };
    memory.set(k, e);
    size += k.length + v.length;
    write(k, e);
    trim();
  },
};

/** Tests only: forget everything kept (memory; the database is left to the test's fake). */
export function resetPhoneKeepForTests(): void { memory.clear(); early.clear(); stale.length = 0; size = 0; clock = 0; db = null; hydrating = null; opening = false; settled = true; version = 0; listeners.clear(); }
