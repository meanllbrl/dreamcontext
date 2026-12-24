import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PARKED_MAX_AGE_MS, claimParked, dropParked, parkedKey, parkedRowsOf, readParked, releaseParked, resetParkedClaimsForTests, saveParked,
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

  // sohbet-anlik-acilis r1 outbox-mark-lost: iOS closing the page while the Mac sleeps never turns
  // his bubble waiting on the wire into a strip row.
  it('his bubble waiting on the wire comes back as his bubble after a reload', () => {
    const now = 5_000_000;
    saveParked('proj', 'chat-1', [
      { id: 'q1', text: 'gitmeyi bekliyor', ts: now - 1000, steerWhenPossible: true, outbox: true },
      { id: 'q2', text: 'sıradaki', ts: now - 500 },
    ]);
    expect(readParked('proj', 'chat-1', now)).toEqual({ rows: [
      { text: 'gitmeyi bekliyor', ts: now - 1000, steerWhenPossible: true, outbox: true },
      { text: 'sıradaki', ts: now - 500 },
    ] });
    store.map.set(parkedKey('proj', 'chat-2'), JSON.stringify({ rows: [{ text: 'x', ts: now, outbox: 'yes' }] }));
    expect(readParked('proj', 'chat-2', now)).toEqual({ rows: [{ text: 'x', ts: now }] });
  });

  it('a sent queue clears the entry, so a reload never sends it twice', () => {
    saveParked('proj', 'chat-1', [{ id: 'q1', text: 'bir', ts: 1 }]);
    expect(store.map.has(parkedKey('proj', 'chat-1'))).toBe(true);
    saveParked('proj', 'chat-1', []);
    expect(store.map.has(parkedKey('proj', 'chat-1'))).toBe(false);
  });

  it('the live session owns the entry: a second live session for the chat gets nothing and may not write', () => {
    const now = 1_000;
    saveParked('proj', 'chat-1', [{ id: 'q1', text: 'push it', ts: now }]);
    const a = claimParked('proj', 'chat-1', 'chat-1a', now);
    expect(a.owned).toBe(true);
    expect(a.rows).toHaveLength(1);
    const b = claimParked('proj', 'chat-1', 'chat-1b', now);
    expect(b).toEqual({ rows: [], owned: false });
    expect(claimParked('proj', 'chat-2', 'chat-2a', now)).toEqual({ rows: [], owned: true });
  });

  it('a respawn that does not carry the queue (mode switch, terminal round trip, remount) gets the rows back once the old session releases', () => {
    const now = 1_000;
    saveParked('proj', 'chat-1', [{ id: 'q1', text: 'push it', ts: now }]);
    expect(claimParked('proj', 'chat-1', 'old', now).rows).toHaveLength(1);
    releaseParked('proj', 'chat-1', 'old');
    const next = claimParked('proj', 'chat-1', 'new', now);
    expect(next.owned).toBe(true);
    expect(next.rows.map((r) => r.text)).toEqual(['push it']);
  });

  it('the respawn that carries its queue drops the entry first, so each row arrives exactly once', () => {
    const now = 1_000;
    saveParked('proj', 'chat-1', [{ id: 'q1', text: 'push it', ts: now }]);
    claimParked('proj', 'chat-1', 'old', now);
    releaseParked('proj', 'chat-1', 'old');
    dropParked('proj', 'chat-1');
    expect(claimParked('proj', 'chat-1', 'new', now).rows).toEqual([]);
  });

  it('chat queue -> terminal (released, never claimed by the terminal) -> close drops -> the next claim gets nothing', () => {
    const now = 1_000;
    saveParked('proj', 'chat-1', [{ id: 'q1', text: 'push it', ts: now }]);
    claimParked('proj', 'chat-1', 'chat-session', now);
    releaseParked('proj', 'chat-1', 'chat-session');
    dropParked('proj', 'chat-1');
    expect(claimParked('proj', 'chat-1', 'reopened', now)).toEqual({ rows: [], owned: true });
  });

  it('a release by a non-owner changes nothing', () => {
    claimParked('proj', 'chat-1', 'owner', 1);
    releaseParked('proj', 'chat-1', 'someone-else');
    expect(claimParked('proj', 'chat-1', 'third', 1).owned).toBe(false);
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

  it('wiring: the session claims as itself, writes only as owner, releases on dispose; close and the carrying respawn drop after dispose', () => {
    const root = join(__dirname, '../../dashboard/src/components/sleepy');
    const session = readFileSync(join(root, 'chatSession.ts'), 'utf8');
    expect(session).toContain('claimParked(vault, claudeId, id, Date.now())');
    expect(session).toContain('if (!back.owned) parkDurable = false;');
    expect(session).not.toMatch(/readParked\(/);
    expect(session).toContain('saveParked(vault, claudeId, conv.queued, paused)');
    // dispose releases FIRST, in a finally, before any teardown step that could throw.
    const dispose = session.slice(session.indexOf('function dispose(opts?: { respawn?: boolean }): void {'));
    expect(dispose.indexOf('finally { releaseParked(vault, claudeId, id); }')).toBeGreaterThan(0);
    expect(dispose.indexOf('finally { releaseParked(vault, claudeId, id); }')).toBeLessThan(dispose.indexOf('renderFlush.cancel()'));
    const surface = readFileSync(join(root, 'AgentSurface.tsx'), 'utf8');
    // closeSessionById: dispose, then drop, for ANY tab kind (a chat turned terminal too).
    const close = surface.slice(surface.indexOf('const closeSessionById = useCallback('));
    const disposeAt = close.indexOf('sessions.current.get(sid)?.dispose()');
    const dropAt = close.indexOf('if (vault && claudeId) dropParked(vault, claudeId);');
    expect(disposeAt).toBeGreaterThan(0);
    expect(dropAt).toBeGreaterThan(disposeAt);
    expect(dropAt).toBeLessThan(close.indexOf('}, [vault]);'));
    // resumeChatSession (the one respawn with carryQueueInto): dispose, then drop, before spawn.
    const resume = surface.slice(surface.indexOf('const oldQueued = cs.getModel().queued;'));
    expect(resume.indexOf('cs.dispose({ respawn: true })')).toBeLessThan(resume.indexOf('if (vault) dropParked(vault, cs.claudeId)'));
    expect(resume.indexOf('if (vault) dropParked(vault, cs.claudeId)')).toBeLessThan(resume.indexOf('carryQueueInto('));
    // Resume and a mode change: both drop the stored copy after the dispose, then carry.
    expect((surface.match(/carryQueueInto\(s/g) ?? []).length).toBe(2);
    const mode = surface.slice(surface.indexOf('const changeChatMode'));
    expect(mode.indexOf('chat.dispose({ respawn: true })')).toBeLessThan(mode.indexOf('if (vault) dropParked(vault, chat.claudeId)'));
    expect(mode.indexOf('if (vault) dropParked(vault, chat.claudeId)')).toBeLessThan(mode.indexOf('carryQueueInto('));
  });
});
