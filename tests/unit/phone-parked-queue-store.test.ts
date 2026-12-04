import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PARKED_MAX_AGE_MS, parkedKey, parkedRowsOf, readParked, saveParked,
} from '../../dashboard/src/components/sleepy/chat/parkedQueueStore.js';

/** A minimal localStorage. */
function fakeStorage() {
  const m = new Map<string, string>();
  return {
    map: m,
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => { m.set(k, String(v)); },
    removeItem: (k: string) => { m.delete(k); },
  };
}

describe('the phone parked queue store (r1 parked-message-not-durable)', () => {
  let store: ReturnType<typeof fakeStorage>;
  beforeEach(() => {
    store = fakeStorage();
    vi.stubGlobal('window', { localStorage: store });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('a parked message survives the page: saved, then read back for the same chat only', () => {
    const now = 5_000_000;
    saveParked('proj', 'chat-1', [{ id: 'q1', text: 'Mac uyanınca bunu yap', ts: now - 1000, steerWhenPossible: true }]);
    expect(readParked('proj', 'chat-1', now)).toEqual([{ text: 'Mac uyanınca bunu yap', ts: now - 1000, steerWhenPossible: true }]);
    expect(readParked('proj', 'chat-2', now)).toEqual([]);
    expect(readParked('other', 'chat-1', now)).toEqual([]);
  });

  it('a sent queue clears the entry, so a reload never sends it twice', () => {
    saveParked('proj', 'chat-1', [{ id: 'q1', text: 'bir', ts: 1 }]);
    expect(store.map.has(parkedKey('proj', 'chat-1'))).toBe(true);
    saveParked('proj', 'chat-1', []);
    expect(store.map.has(parkedKey('proj', 'chat-1'))).toBe(false);
  });

  it('keeps only the owner\'s own rows, never the server-held resubmit', () => {
    expect(parkedRowsOf([
      { id: 'a', text: 'mine', ts: 1 },
      { id: 'b', text: 'held', ts: 2, resubmit: true },
      { id: 'c', text: '   ', ts: 3 },
    ])).toEqual([{ text: 'mine', ts: 1 }]);
  });

  it('drops stale and malformed rows on read, never throws on junk', () => {
    const now = 10 * PARKED_MAX_AGE_MS;
    store.setItem(parkedKey('p', 'c'), JSON.stringify([
      { text: 'old', ts: now - PARKED_MAX_AGE_MS - 1 },
      { text: 'fresh', ts: now - 10 },
      { text: 5, ts: now },
      null,
    ]));
    expect(readParked('p', 'c', now)).toEqual([{ text: 'fresh', ts: now - 10 }]);
    store.setItem(parkedKey('p', 'c'), '{not json');
    expect(readParked('p', 'c', now)).toEqual([]);
  });
});
