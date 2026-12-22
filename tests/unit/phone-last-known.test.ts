// telefon-app-acilis-hiz: the phone keeps the chat and Apps lists as the Mac last answered them, so a
// cold open draws them at once and the Mac's answer refreshes them behind (Telegram's "already loaded").
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../dashboard/src/lib/phoneSurface.js', () => ({ isMacPhoneSurface: () => true, phoneAllows: () => true, isPhoneSurface: () => true }));

const { readLastKnown, writeLastKnown, lastKnownQuery, clearLastKnown, LAST_KNOWN_MAX_AGE_MS, LAST_KNOWN_MAX_CHARS } = await import('../../dashboard/src/lib/phoneLastKnown.js');

function memStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); }, m,
    get length() { return m.size; }, key: (i: number) => [...m.keys()][i] ?? null,
  };
}

describe('the last known screen', () => {
  it('keeps an answer and reads it back on the phone', () => {
    const store = memStore();
    writeLastKnown('apps:acme', { apps: [{ slug: 'a' }] }, { store, now: 1000 });
    expect(readLastKnown('apps:acme', { store, now: 2000 })).toEqual({ apps: [{ slug: 'a' }] });
  });

  it('the Mac window never keeps or reads it', () => {
    const store = memStore();
    writeLastKnown('apps:acme', { apps: [] }, { store, phone: false });
    expect(store.m.size).toBe(0);
    writeLastKnown('apps:acme', { apps: [] }, { store });
    expect(readLastKnown('apps:acme', { store, phone: false })).toBeUndefined();
  });

  it('a copy older than a week, a broken one or none is not drawn', () => {
    const store = memStore();
    writeLastKnown('k', [1], { store, now: 0 });
    expect(readLastKnown('k', { store, now: LAST_KNOWN_MAX_AGE_MS + 1 })).toBeUndefined();
    store.setItem('dc-phone-last:k', '{not json');
    expect(readLastKnown('k', { store })).toBeUndefined();
    expect(readLastKnown('none', { store })).toBeUndefined();
  });

  it('an answer too big is not kept, and drops the older copy', () => {
    const store = memStore();
    writeLastKnown('k', [1], { store });
    writeLastKnown('k', 'x'.repeat(LAST_KNOWN_MAX_CHARS), { store });
    expect(readLastKnown('k', { store })).toBeUndefined();
  });

  it('a full storage drops the older copy instead of drawing it as the last one', () => {
    const store = memStore();
    writeLastKnown('k', [1], { store });
    const full = { ...store, getItem: store.getItem, removeItem: store.removeItem, setItem: () => { throw new Error('QuotaExceededError'); } };
    writeLastKnown('k', [2], { store: full });
    expect(readLastKnown('k', { store })).toBeUndefined();
  });

  it('a refused read (401/403) clears every kept copy and nothing else', async () => {
    const store = memStore();
    vi.stubGlobal('localStorage', store);
    writeLastKnown('a', [1]);
    writeLastKnown('b', [2]);
    store.setItem('other', 'x');
    const q = lastKnownQuery('a', async () => { throw Object.assign(new Error('no'), { status: 401 }); });
    await expect(q.queryFn()).rejects.toThrow('no');
    expect([...store.m.keys()]).toEqual(['other']);
    clearLastKnown();
    vi.unstubAllGlobals();
  });

  it('failing storage is silent', () => {
    const store = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('quota'); }, removeItem: () => {} };
    expect(() => writeLastKnown('k', [1], { store })).not.toThrow();
    expect(readLastKnown('k', { store })).toBeUndefined();
  });

  it('the query draws the kept copy as stale (asked at once) and keeps each new answer', async () => {
    vi.stubGlobal('localStorage', memStore());
    const q = lastKnownQuery('q', async () => ({ n: 2 }));
    expect(q.initialDataUpdatedAt).toBe(0);
    expect(await q.queryFn()).toEqual({ n: 2 });
    expect(q.initialData()).toEqual({ n: 2 });
    vi.unstubAllGlobals();
  });
});
