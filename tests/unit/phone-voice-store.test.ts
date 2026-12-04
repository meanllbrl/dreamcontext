/**
 * The phone's voice notes (plan pwa-liquid-glass C7): its OWN IndexedDB database, capped by count
 * and bytes, oldest evicted first, found again by chat and exact text, never another chat's; a
 * refused open or a quota error is a quiet null; the hands-free record's database is never opened.
 * IndexedDB is faked in memory (only the calls the store makes).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  VOICE_DB_NAME, VOICE_MAX_BYTES, VOICE_MAX_TAKES, evictionPlan, getByChat, getByRef, pickByChat, putTake, resetVoiceStoreForTests,
  type VoiceTake,
} from '../../dashboard/src/components/phone/phoneVoiceStore.js';

/** A minimal in-memory IndexedDB: open, one store keyed by `ref`, get/put/delete/getAll. */
function fakeIdb(opts: { failPut?: boolean } = {}) {
  const dbs = new Map<string, Map<string, Map<string, unknown>>>();
  const opened: string[] = [];
  const later = (fn: () => void) => setTimeout(fn, 0);
  const request = <T>(run: () => T, fail = false) => {
    const r: { result?: T; error?: Error; onsuccess?: () => void; onerror?: () => void } = {};
    later(() => {
      if (fail) { r.error = new Error('QuotaExceededError'); r.onerror?.(); return; }
      r.result = run(); r.onsuccess?.();
    });
    return r;
  };
  const factory = {
    open(name: string) {
      opened.push(name);
      const r: Record<string, unknown> & { result?: unknown } = {};
      later(() => {
        const fresh = !dbs.has(name);
        if (fresh) dbs.set(name, new Map());
        const stores = dbs.get(name)!;
        const db = {
          objectStoreNames: { contains: (s: string) => stores.has(s) },
          createObjectStore: (s: string) => { stores.set(s, new Map()); return { createIndex: () => {} }; },
          transaction: (s: string) => ({
            objectStore: () => {
              const m = stores.get(s)!;
              return {
                get: (k: string) => request(() => m.get(k)),
                getAll: () => request(() => [...m.values()]),
                put: (v: { ref: string }) => request(() => { m.set(v.ref, v); return v.ref; }, !!opts.failPut),
                delete: (k: string) => request(() => { m.delete(k); }),
              };
            },
          }),
        };
        r.result = db;
        if (fresh) (r.onupgradeneeded as (() => void) | undefined)?.();
        (r.onsuccess as (() => void) | undefined)?.();
      });
      return r;
    },
  };
  return { factory, opened, dbs };
}

const blob = (bytes: number) => ({ size: bytes }) as unknown as Blob;

beforeEach(() => resetVoiceStoreForTests());
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('evictionPlan (caps)', () => {
  const take = (ref: string, at: number, bytes = 10): Pick<VoiceTake, 'ref' | 'at' | 'blob'> => ({ ref, at, blob: blob(bytes) });

  it('by count: the oldest go first', () => {
    const takes = Array.from({ length: VOICE_MAX_TAKES + 2 }, (_, i) => take(`r${i}`, i));
    expect(evictionPlan(takes)).toEqual(['r0', 'r1']);
  });

  it('by bytes: oldest first until under the cap, never the one just written', () => {
    const big = VOICE_MAX_BYTES / 2;
    expect(evictionPlan([take('new', 3, big), take('a', 1, big), take('b', 2, big)], 'new')).toEqual(['a']);
  });

  it('under both caps: nothing', () => {
    expect(evictionPlan([take('a', 1), take('b', 2)])).toEqual([]);
  });
});

describe('pickByChat', () => {
  const t = (ref: string, conversationId: string, text: string, at: number): VoiceTake => ({ ref, conversationId, text, at, ms: 1000, blob: blob(1) });
  const takes = [t('a', 'c1', 'hello there', 100), t('b', 'c1', 'hello there', 900), t('c', 'c2', 'hello there', 500)];

  it('same chat and exact trimmed text; the nearest of two to ts', () => {
    expect(pickByChat(takes, 'c1', '  hello there ', 850)?.ref).toBe('b');
    expect(pickByChat(takes, 'c1', 'hello there', 120)?.ref).toBe('a');
  });

  it('never another chat\'s, never a near text', () => {
    expect(pickByChat(takes, 'c3', 'hello there', 500)).toBeNull();
    expect(pickByChat(takes, 'c1', 'hello', 500)).toBeNull();
    expect(pickByChat(takes, 'c2', 'hello there', 0)?.ref).toBe('c');
  });

  it('a typed message with the same words much later is not that voice note (r1)', () => {
    const spoken = [t('v', 'c1', 'devam', 1_000_000)];
    expect(pickByChat(spoken, 'c1', 'devam', 1_000_000 + 30_000)?.ref).toBe('v');
    expect(pickByChat(spoken, 'c1', 'devam', 1_000_000 + 3 * 60 * 60 * 1000)).toBeNull();
  });
});

describe('the IndexedDB store', () => {
  it('put then get by ref and by chat, in its own database only', async () => {
    const idb = fakeIdb();
    vi.stubGlobal('indexedDB', idb.factory);
    expect(await putTake('take-1', { blob: blob(5), ms: 2500, conversationId: 'conv-1', text: ' Merhaba ' })).toBe(true);
    expect((await getByRef('take-1'))?.ms).toBe(2500);
    expect((await getByChat('conv-1', 'Merhaba'))?.ref).toBe('take-1');
    expect(await getByChat('conv-2', 'Merhaba')).toBeNull();
    expect(new Set(idb.opened)).toEqual(new Set([VOICE_DB_NAME]));
  });

  it('evicts over the count cap after a write, only from its own store', async () => {
    const idb = fakeIdb();
    vi.stubGlobal('indexedDB', idb.factory);
    for (let i = 0; i < VOICE_MAX_TAKES + 1; i++) {
      await putTake(`r${i}`, { blob: blob(1), ms: 1, conversationId: 'c', text: `t${i}` });
    }
    const store = idb.dbs.get(VOICE_DB_NAME)!.get('takes')!;
    expect(store.size).toBe(VOICE_MAX_TAKES);
    expect(store.has(`r${VOICE_MAX_TAKES}`)).toBe(true);
  });

  it('a quota error on write is a quiet false; no IndexedDB at all is a quiet null', async () => {
    vi.stubGlobal('indexedDB', fakeIdb({ failPut: true }).factory);
    expect(await putTake('x', { blob: blob(1), ms: 1, conversationId: 'c', text: 't' })).toBe(false);
    resetVoiceStoreForTests();
    vi.stubGlobal('indexedDB', undefined);
    expect(await getByRef('x')).toBeNull();
    expect(await putTake('x', { blob: blob(1), ms: 1, conversationId: 'c', text: 't' })).toBe(false);
  });
});

describe('the hands-free record is untouched', () => {
  const src = readFileSync('dashboard/src/components/phone/phoneVoiceStore.ts', 'utf8');
  const contract = readFileSync('dashboard/src/components/handsfree/macContract.ts', 'utf8');

  it('the store imports nothing from the Mac contract and never names its database', () => {
    expect(src).not.toMatch(/from ['"][^'"]*macContract/);
    expect(src).not.toMatch(/PHONE_DB_NAME|PHONE_DB_VERSION/);
    const name = contract.match(/PHONE_DB_NAME\s*=\s*['"]([^'"]+)['"]/)?.[1];
    if (name) expect(name).not.toBe(VOICE_DB_NAME);
  });
});
