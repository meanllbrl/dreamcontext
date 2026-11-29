import { PHONE_DB_KEY, PHONE_DB_NAME, PHONE_DB_STORE, PHONE_DB_VERSION, PHONE_PENDING_MAX, type PhoneRecord } from '../macContract';

/**
 * The phone's pinned record (C5): ONE IndexedDB database and store on the Mac's origin, shared
 * with the off page (`/handsfree-offline.html`, which reads it without the app's bundle). It
 * holds the device's wake key, the conversation the phone last sent in (`lastChat`) and the off
 * page's unsent text (`pending`). Every read goes through {@link shapeOf}: a malformed field is
 * dropped, never used. The server still decides (`isMacExposed`, `sanitizeUuid`).
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function str(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= max;
}

/** Pure: the read-back value with every field shape-checked (the off page's own rule). */
export function shapeOf(raw: unknown): PhoneRecord {
  const out: PhoneRecord = { v: 1 };
  const r = raw as Partial<PhoneRecord> | null;
  if (!r || typeof r !== 'object' || r.v !== 1) return out;
  const k = r.wakeKey as { kid?: unknown; key?: { privateKey?: unknown } } | undefined;
  if (k && str(k.kid, 64) && k.key && typeof k.key === 'object' && k.key.privateKey) out.wakeKey = { kid: k.kid, key: k.key };
  const c = r.lastChat as Partial<NonNullable<PhoneRecord['lastChat']>> | undefined;
  if (c && str(c.vault, 200) && typeof c.conversationId === 'string' && UUID_RE.test(c.conversationId)
    && (c.kind === 'chat' || c.kind === 'super') && typeof c.title === 'string' && c.title.length <= 300) {
    out.lastChat = { vault: c.vault, conversationId: c.conversationId, kind: c.kind, title: c.title };
  }
  const p = r.pending as Partial<NonNullable<PhoneRecord['pending']>> | undefined;
  if (p && str(p.id, 64) && typeof p.text === 'string' && p.text.length <= PHONE_PENDING_MAX && typeof p.savedAt === 'number') {
    out.pending = { id: p.id, text: p.text, savedAt: p.savedAt, ...(typeof p.armedAt === 'number' ? { armedAt: p.armedAt } : {}) };
  }
  return out;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('no indexedDB')); return; }
    const req = indexedDB.open(PHONE_DB_NAME, PHONE_DB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(PHONE_DB_STORE)) req.result.createObjectStore(PHONE_DB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** The record, shape-checked; `{v: 1}` when there is none or it cannot be read. */
export async function readPhoneRecord(): Promise<PhoneRecord> {
  try {
    const db = await open();
    const raw = await new Promise<unknown>((resolve) => {
      try {
        const q = db.transaction(PHONE_DB_STORE, 'readonly').objectStore(PHONE_DB_STORE).get(PHONE_DB_KEY);
        q.onsuccess = () => resolve(q.result ?? null);
        q.onerror = () => resolve(null);
      } catch { resolve(null); }
    });
    db.close();
    return shapeOf(raw);
  } catch {
    return { v: 1 };
  }
}

/** Read, change, write back in one go (the change sees the shape-checked record). */
export async function patchPhoneRecord(change: (r: PhoneRecord) => PhoneRecord): Promise<boolean> {
  try {
    const next = change(await readPhoneRecord());
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PHONE_DB_STORE, 'readwrite');
      tx.objectStore(PHONE_DB_STORE).put(next, PHONE_DB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return true;
  } catch {
    return false;
  }
}

/** After a send on the phone surface the server accepted: the conversation it went to, with
 *  that conversation's OWN project (never the project on screen by assumption). */
export function rememberLastChat(chat: NonNullable<PhoneRecord['lastChat']>): Promise<boolean> {
  if (!UUID_RE.test(chat.conversationId)) return Promise.resolve(false);
  return patchPhoneRecord((r) => ({ ...r, lastChat: { ...chat, title: chat.title.slice(0, 300) } }));
}

/** The `deliver` handler sent the text once: the pending record goes. Only the one it delivered. */
export function clearPending(id: string): Promise<boolean> {
  return patchPhoneRecord((r) => {
    if (r.pending?.id !== id) return r;
    const { pending: _gone, ...rest } = r;
    return rest;
  });
}
