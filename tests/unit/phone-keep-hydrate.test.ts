/**
 * telefon-kucuk-paket root 2: the phone's first frame no longer waits for IndexedDB. The kept
 * store is read beside it, the pinned avatar pictures first; what read a copy at mount reads it
 * again when the version moves, and a chat seeded meanwhile waits for the read (bounded).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PINNED_PREFIX, hydratePhoneKeep, phoneKeepPending, phoneKeepStore, phoneKeepVersion, resetPhoneKeepForTests, subscribePhoneKeep,
} from '../../dashboard/src/lib/phoneKeep';
import { setPhoneSurfaceForTests } from '../../dashboard/src/lib/phoneSurface';

/** A small in-memory IndexedDB: one database, one store, cursors in key order over a range. */
function fakeIdb(rows: Record<string, { v: string; at: number }>, log: string[]) {
  const data = new Map(Object.entries(rows));
  const later = (f: () => void) => setTimeout(f, 0);
  const store = {
    openCursor(range?: { lower: string; upper: string }) {
      log.push(range ? `cursor ${range.lower}..` : 'cursor all');
      const keys = [...data.keys()].sort().filter((k) => !range || (k >= range.lower && k <= range.upper));
      const req: { result: unknown; onsuccess: (() => void) | null; onerror: (() => void) | null } = { result: null, onsuccess: null, onerror: null };
      let i = 0;
      const step = () => later(() => {
        const k = keys[i];
        req.result = k === undefined ? null : { key: k, value: data.get(k), continue: () => { i += 1; step(); } };
        req.onsuccess?.();
      });
      step();
      return req;
    },
    put(v: { v: string; at: number }, k: string) { data.set(k, v); },
    delete(k: string) { data.delete(k); },
  };
  const db = { transaction: () => ({ objectStore: () => store }) };
  return {
    data,
    indexedDB: {
      open() {
        const req: { result: unknown; onsuccess: (() => void) | null; onupgradeneeded: null; onerror: null; onblocked: null } = { result: db, onsuccess: null, onupgradeneeded: null, onerror: null, onblocked: null };
        later(() => req.onsuccess?.());
        return req;
      },
    },
    IDBKeyRange: { bound: (lower: string, upper: string) => ({ lower, upper }) },
  };
}

const g = globalThis as unknown as Record<string, unknown>;

describe('the phone keep is read beside the first frame', () => {
  let log: string[];
  beforeEach(() => {
    resetPhoneKeepForTests();
    setPhoneSurfaceForTests('mac');
    log = [];
    const now = Date.now();
    const f = fakeIdb({
      [`${PINNED_PREFIX}super:A`]: { v: 'data:image/png;base64,PIC', at: now },
      'chat-transcript:A:c1': { v: '{"items":[1]}', at: now },
    }, log);
    g.indexedDB = f.indexedDB;
    g.IDBKeyRange = f.IDBKeyRange;
  });
  afterEach(() => {
    resetPhoneKeepForTests();
    setPhoneSurfaceForTests(null);
    delete g.indexedDB;
    delete g.IDBKeyRange;
  });

  it('nothing is pending before the read starts (the desktop and tests stay synchronous)', () => {
    expect(phoneKeepPending()).toBeNull();
  });

  it('reads the pictures first, tells listeners, then the chat tails, and settles', async () => {
    const seen: Array<[number, string | null, string | null]> = [];
    subscribePhoneKeep(() => seen.push([phoneKeepVersion(), phoneKeepStore.getItem(`${PINNED_PREFIX}super:A`), phoneKeepStore.getItem('chat-transcript:A:c1')]));
    const p = hydratePhoneKeep();
    // Started, not awaited by anyone: the store is empty and a seeding chat has something to wait on.
    expect(phoneKeepStore.getItem(`${PINNED_PREFIX}super:A`)).toBeNull();
    expect(phoneKeepPending()).not.toBeNull();
    await p;
    expect(log[0]).toBe(`cursor ${PINNED_PREFIX}..`);
    expect(log[1]).toBe('cursor all');
    // First bump: the picture is in, the tail not yet. Second: both.
    expect(seen[0]).toEqual([1, 'data:image/png;base64,PIC', null]);
    expect(seen[1]).toEqual([2, 'data:image/png;base64,PIC', '{"items":[1]}']);
    expect(phoneKeepPending()).toBeNull();
  });

  it('a write made before the read lands is newer than the stored copy and is saved once it opens', async () => {
    const p = hydratePhoneKeep();
    phoneKeepStore.setItem('chat-transcript:A:c1', '{"items":[2]}');
    await p;
    expect(phoneKeepStore.getItem('chat-transcript:A:c1')).toBe('{"items":[2]}');
  });
});

describe('the readers that read a kept copy once', () => {
  const src = (p: string) => readFileSync(join(__dirname, '..', '..', 'dashboard', 'src', p), 'utf8');
  it('a chat seeded while the read runs waits for it first', () => {
    expect(src('components/sleepy/chatSession.ts')).toMatch(/readKeptChatTranscript\(vault, claudeId\)[\s\S]{0,900}phoneKeepPending\(\)[\s\S]{0,120}await pendingKeep[\s\S]{0,80}showKept\(\);/);
  });
  it('an avatar reads its kept picture again when the store lands', () => {
    expect(src('components/phone/glass/PhoneChatRow.tsx')).toMatch(/\[kind, keep, keptVersion\]/);
  });
  it('a child pane shows its kept tail when it lands (placeholder) as well as at creation', () => {
    const s = src('components/sleepy/super/ChildTranscript.tsx');
    expect(s).toContain('usePhoneKeepVersion()');
    expect(s).toMatch(/placeholderData: keptItems/);
  });
});
