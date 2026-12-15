/**
 * The phone's own voice notes (plan pwa-liquid-glass C7, D16): the audio of every voice message
 * this phone sent, kept ON THIS PHONE so the own voice bubble plays it now, after a reload, after
 * the app reopens and after a hand-over.
 *
 * Its OWN IndexedDB database (`dc-phone-voice`, version 1, store `takes`). It never opens the
 * hands-free record's database and imports nothing from the Mac contract: the paired record stays
 * byte-identical. Keyed by the take ref; found again by the chat's id and the message's exact
 * text (a history-seeded item carries no ref). Capped at 50 takes and 25 MB, the oldest evicted
 * first, only from its own store. Any failure (no IndexedDB, a refused open, a quota error) is a
 * quiet null: the bubble shows the text instead.
 */

export const VOICE_DB_NAME = 'dc-phone-voice';
export const VOICE_DB_VERSION = 1;
export const VOICE_STORE = 'takes';
export const VOICE_MAX_TAKES = 50;
export const VOICE_MAX_BYTES = 25 * 1024 * 1024;

export interface VoiceTake {
  ref: string;
  blob: Blob;
  /** The recording's length in ms. */
  ms: number;
  /** Epoch ms it was stored. */
  at: number;
  /** `session.claudeId` of the chat it was sent in. */
  conversationId: string;
  /** The trimmed message text `writeUser` wrote. */
  text: string;
}

const blobSize = (b: Blob | undefined): number => (b && typeof b.size === 'number' ? b.size : 0);

/**
 * Which takes a store over its caps drops, oldest first (pure). `keep` is never dropped (the
 * take just written), unless it alone is over the byte cap.
 */
export function evictionPlan(takes: readonly Pick<VoiceTake, 'ref' | 'at' | 'blob'>[], keep?: string,
  caps: { takes: number; bytes: number } = { takes: VOICE_MAX_TAKES, bytes: VOICE_MAX_BYTES }): string[] {
  const order = [...takes].sort((a, b) => a.at - b.at);
  let count = order.length;
  let bytes = order.reduce((n, t) => n + blobSize(t.blob), 0);
  const drop: string[] = [];
  for (const t of order) {
    if (count <= caps.takes && bytes <= caps.bytes) break;
    if (t.ref === keep && order.length > 1) continue;
    drop.push(t.ref);
    count -= 1;
    bytes -= blobSize(t.blob);
  }
  return drop;
}

/** How far a message's time may sit from its take's: a typed "devam" hours after a spoken one is
 *  not that voice note. */
export const VOICE_MATCH_MS = 2 * 60 * 1000;

/** The take for a history item (pure): same chat, exactly the same trimmed text, and (when the
 *  message's time is known) within {@link VOICE_MATCH_MS} of it; nearest `ts` when two match.
 *  Never another chat's. */
export function pickByChat(takes: readonly VoiceTake[], conversationId: string, text: string, ts?: number): VoiceTake | null {
  const want = text.trim();
  if (!conversationId || !want) return null;
  const hits = takes.filter((t) => t.conversationId === conversationId && t.text === want
    && (typeof ts !== 'number' || Math.abs(t.at - ts) <= VOICE_MATCH_MS));
  if (!hits.length) return null;
  if (hits.length === 1 || typeof ts !== 'number') return hits[hits.length - 1];
  return hits.reduce((best, t) => (Math.abs(t.at - ts) < Math.abs(best.at - ts) ? t : best));
}

// ─── IndexedDB ────────────────────────────────────────────────────────────────────────────────

function idb(): IDBFactory | null {
  try {
    const f = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    return f && typeof f.open === 'function' ? f : null;
  } catch { return null; }
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('idb'));
  });
}

let opening: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (opening) return opening;
  const f = idb();
  if (!f) return Promise.resolve(null);
  opening = new Promise<IDBDatabase | null>((resolve) => {
    let r: IDBOpenDBRequest;
    try { r = f.open(VOICE_DB_NAME, VOICE_DB_VERSION); } catch { resolve(null); return; }
    r.onupgradeneeded = () => {
      try {
        const db = r.result;
        if (!db.objectStoreNames.contains(VOICE_STORE)) {
          const s = db.createObjectStore(VOICE_STORE, { keyPath: 'ref' });
          s.createIndex('byChat', ['conversationId', 'text'], { unique: false });
        }
      } catch { /* the open's own error path answers */ }
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => resolve(null);
    r.onblocked = () => resolve(null);
  }).then((db) => { if (!db) opening = null; return db; });
  return opening;
}

/** Test seam: forget the cached connection. */
export function resetVoiceStoreForTests(): void { opening = null; }

async function all(db: IDBDatabase): Promise<VoiceTake[]> {
  const tx = db.transaction(VOICE_STORE, 'readonly');
  return (await req(tx.objectStore(VOICE_STORE).getAll())) as VoiceTake[];
}

/** Store a sent take, then evict over the caps. Resolves false on any failure. */
export async function putTake(ref: string, v: { blob: Blob; ms: number; conversationId: string; text: string }): Promise<boolean> {
  if (!ref || !v.conversationId) return false;
  try {
    const db = await openDb();
    if (!db) return false;
    const take: VoiceTake = { ref, blob: v.blob, ms: Math.max(0, Math.round(v.ms)), at: Date.now(), conversationId: v.conversationId, text: v.text.trim() };
    const tx = db.transaction(VOICE_STORE, 'readwrite');
    await req(tx.objectStore(VOICE_STORE).put(take));
    await evict(ref);
    return true;
  } catch { return false; }
}

export async function getByRef(ref: string): Promise<VoiceTake | null> {
  if (!ref) return null;
  try {
    const db = await openDb();
    if (!db) return null;
    const tx = db.transaction(VOICE_STORE, 'readonly');
    return ((await req(tx.objectStore(VOICE_STORE).get(ref))) as VoiceTake | undefined) ?? null;
  } catch { return null; }
}

export async function getByChat(conversationId: string, text: string, ts?: number): Promise<VoiceTake | null> {
  try {
    const db = await openDb();
    if (!db) return null;
    return pickByChat(await all(db), conversationId, text, ts);
  } catch { return null; }
}

/** Drop one take (a voice chip's copy once its chip went). Quiet on any failure. */
export async function deleteTake(ref: string): Promise<void> {
  if (!ref) return;
  try {
    const db = await openDb();
    if (!db) return;
    const tx = db.transaction(VOICE_STORE, 'readwrite');
    await req(tx.objectStore(VOICE_STORE).delete(ref));
  } catch { /* quiet */ }
}

/** Drop the oldest takes over the caps (only from this store). */
export async function evict(keep?: string): Promise<void> {
  try {
    const db = await openDb();
    if (!db) return;
    const drop = evictionPlan(await all(db), keep);
    if (!drop.length) return;
    const tx = db.transaction(VOICE_STORE, 'readwrite');
    const s = tx.objectStore(VOICE_STORE);
    await Promise.all(drop.map((ref) => req(s.delete(ref))));
  } catch { /* quiet: the bubble falls back to text */ }
}
