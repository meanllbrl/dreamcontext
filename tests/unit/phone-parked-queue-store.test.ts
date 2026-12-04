import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PARKED_MAX_AGE_MS, claimParked, dropParked, parkedKey, parkedRowsOf, readParked, resetParkedClaimsForTests, saveParked,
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

describe('the phone parked queue store (r1 parked-message-not-durable, r2 restored-queue-diverges)', () => {
  let store: ReturnType<typeof fakeStorage>;
  beforeEach(() => {
    store = fakeStorage();
    vi.stubGlobal('window', { localStorage: store });
    resetParkedClaimsForTests();
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('a parked message survives the page: saved, then read back for the same chat only', () => {
    const now = 5_000_000;
    saveParked('proj', 'chat-1', [{ id: 'q1', text: 'Mac uyanınca bunu yap', ts: now - 1000, steerWhenPossible: true }]);
    expect(readParked('proj', 'chat-1', now)).toEqual({ rows: [{ text: 'Mac uyanınca bunu yap', ts: now - 1000, steerWhenPossible: true }] });
    expect(readParked('proj', 'chat-2', now)).toEqual({ rows: [] });
    expect(readParked('other', 'chat-1', now)).toEqual({ rows: [] });
  });

  it('a sent queue clears the entry, so a reload never sends it twice', () => {
    saveParked('proj', 'chat-1', [{ id: 'q1', text: 'bir', ts: 1 }]);
    expect(store.map.has(parkedKey('proj', 'chat-1'))).toBe(true);
    saveParked('proj', 'chat-1', []);
    expect(store.map.has(parkedKey('proj', 'chat-1'))).toBe(false);
  });

  it('only the first session of a chat in a page load takes the rows back: a respawn carries its own queue', () => {
    const now = 1_000;
    saveParked('proj', 'chat-1', [{ id: 'q1', text: 'push it', ts: now }]);
    expect(claimParked('proj', 'chat-1', now).rows).toHaveLength(1);
    expect(claimParked('proj', 'chat-1', now).rows).toEqual([]);
    expect(claimParked('proj', 'chat-2', now).rows).toEqual([]);
  });

  it('a paused queue comes back paused', () => {
    saveParked('proj', 'chat-1', [{ id: 'q1', text: 'held back', ts: 10 }], true);
    expect(readParked('proj', 'chat-1', 20)).toEqual({ rows: [{ text: 'held back', ts: 10 }], paused: true });
    saveParked('proj', 'chat-1', [{ id: 'q1', text: 'held back', ts: 10 }], false);
    expect(readParked('proj', 'chat-1', 20).paused).toBeUndefined();
  });

  it('closing the chat drops its rows', () => {
    saveParked('proj', 'chat-1', [{ id: 'q1', text: 'bir', ts: 1 }]);
    dropParked('proj', 'chat-1');
    expect(store.map.size).toBe(0);
  });

  it('keeps only the owner\'s own rows, never the server-held resubmit', () => {
    expect(parkedRowsOf([
      { id: 'a', text: 'mine', ts: 1 },
      { id: 'b', text: 'held', ts: 2, resubmit: true },
      { id: 'c', text: '   ', ts: 3 },
    ])).toEqual([{ text: 'mine', ts: 1 }]);
  });

  it('drops stale and malformed rows on read, removes an entry with nothing fresh, never throws on junk', () => {
    const now = 10 * PARKED_MAX_AGE_MS;
    store.setItem(parkedKey('p', 'c'), JSON.stringify({ rows: [
      { text: 'old', ts: now - PARKED_MAX_AGE_MS - 1 },
      { text: 'fresh', ts: now - 10 },
      { text: 5, ts: now },
      null,
    ] }));
    expect(readParked('p', 'c', now)).toEqual({ rows: [{ text: 'fresh', ts: now - 10 }] });
    store.setItem(parkedKey('p', 'c'), JSON.stringify({ rows: [{ text: 'old', ts: 0 }] }));
    expect(readParked('p', 'c', now)).toEqual({ rows: [] });
    expect(store.map.has(parkedKey('p', 'c'))).toBe(false);
    store.setItem(parkedKey('p', 'c'), '{not json');
    expect(readParked('p', 'c', now)).toEqual({ rows: [] });
  });

  it('wiring: the session claims (never plain-reads) and mirrors the paused state; the one close path drops', () => {
    const root = join(__dirname, '../../dashboard/src/components/sleepy');
    const session = readFileSync(join(root, 'chatSession.ts'), 'utf8');
    expect(session).toContain('claimParked(vault, claudeId, Date.now())');
    expect(session).not.toMatch(/readParked\(/);
    expect(session).toContain('saveParked(vault, claudeId, conv.queued, paused)');
    const surface = readFileSync(join(root, 'AgentSurface.tsx'), 'utf8');
    expect(surface).toContain('dropParked(vault, claudeId)');
  });
});
