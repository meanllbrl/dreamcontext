/**
 * masaustu-super-anlik: a click on a project's Super Agent row draws the stage and its
 * conversation from what this window kept of THAT project, and the server's answers replace it.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  keepSuperRecord, keepSuperTranscript, prefetchSupers, readKeptSuperRecord, readKeptSuperTranscript,
  resetSuperPrefetchForTests, transcriptTail,
} from '../../dashboard/src/components/sleepy/super/superKept';
import { readSuperStateView, SUPER_STATE_VERSION } from '../../dashboard/src/lib/superTypes';
import { keepRoot, readKeptRoot } from '../../dashboard/src/context/ProjectContext';
import type { HistoryEntry } from '../../dashboard/src/components/sleepy/chatSession';

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
}
const record = (vault: string, over: Record<string, unknown> = {}) => ({
  v: SUPER_STATE_VERSION, vault, enabled: true, session: `s-${vault}`,
  containers: [], queue: [], children: {}, notes: {}, away: {}, ...over,
});
const entry = (i: number, text = `message ${i}`) => ({ kind: 'text', text, ts: i } as unknown as HistoryEntry);

describe('kept Super record', () => {
  it('nothing kept: null, so the stage waits for the server as before', () => {
    expect(readKeptSuperRecord('A', memStore())).toBeNull();
  });

  it('a kept view reads back as the same view', () => {
    const s = memStore();
    const view = readSuperStateView(record('A'))!;
    keepSuperRecord('A', view, s);
    expect(readKeptSuperRecord('A', s)).toEqual(view);
  });

  it('never another project\'s record', () => {
    const s = memStore();
    keepSuperRecord('A', readSuperStateView(record('A')), s);
    expect(readKeptSuperRecord('B', s)).toBeNull();
    expect(readKeptSuperRecord(null, s)).toBeNull();
  });

  it('a copy that no longer parses is not there', () => {
    const s = memStore();
    keepSuperRecord('A', { v: -1, vault: 'A' }, s);
    expect(readKeptSuperRecord('A', s)).toBeNull();
  });
});

describe('kept Super transcript', () => {
  it('keeps only the newest entries that fit, in order', () => {
    const items = Array.from({ length: 50 }, (_, i) => entry(i, 'x'.repeat(100)));
    const tail = transcriptTail(items, 1_000);
    expect(tail.length).toBeGreaterThan(0);
    expect(tail.length).toBeLessThan(50);
    expect(tail.at(-1)).toBe(items[49]);
    expect(tail.map((e) => (e as unknown as { ts: number }).ts)).toEqual(items.slice(50 - tail.length).map((_, i) => 50 - tail.length + i));
  });

  it('one copy per project and Super: a newer conversation replaces the older one', () => {
    const s = memStore();
    keepSuperTranscript('A', 's1', [entry(1), entry(2)], s);
    expect(readKeptSuperTranscript('A', 's1', s)).toEqual([entry(1), entry(2)]);
    expect(readKeptSuperTranscript('B', 's1', s)).toBeNull();
    expect(readKeptSuperTranscript('A', 's2', s)).toBeNull();
    keepSuperTranscript('A', 's2', [entry(3)], s);
    expect(readKeptSuperTranscript('A', 's1', s)).toBeNull();
    expect(readKeptSuperTranscript('A', 's2', s)).toEqual([entry(3)]);
  });

  it('a member\'s Super keeps its own copy beside main\'s, and the keys stay bounded', () => {
    const m = new Map<string, string>();
    const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
    for (let i = 0; i < 20; i++) keepSuperTranscript('A', `main-${i}`, [entry(i)], s);
    keepSuperTranscript('A', 'member-1', [entry(99)], s, 'ege');
    expect(readKeptSuperTranscript('A', 'main-19', s)).toEqual([entry(19)]);
    expect(readKeptSuperTranscript('A', 'member-1', s, 'ege')).toEqual([entry(99)]);
    expect(readKeptSuperTranscript('A', 'member-1', s)).toBeNull();
    expect([...m.keys()].filter((k) => k.includes('super-transcript'))).toHaveLength(2);
  });

  it('an empty transcript keeps nothing', () => {
    const s = memStore();
    keepSuperTranscript('A', 's1', [], s);
    expect(readKeptSuperTranscript('A', 's1', s)).toBeNull();
  });
});

describe('prefetch', () => {
  beforeEach(() => resetSuperPrefetchForTests());

  function fakeApi(records: Record<string, unknown>, calls: string[]) {
    return (vault: string) => ({
      get: async <T,>(path: string): Promise<T> => {
        calls.push(`${vault} ${path}`);
        if (path === '/health') return { contextRoot: `/roots/${vault}` } as T;
        if (path === '/super/state') return records[vault] as T;
        if (path.startsWith('/agent/chat-history')) return { items: [entry(1), entry(2)] } as T;
        throw new Error('unexpected');
      },
    });
  }

  it('reads a handed-over project\'s record and its transcript, once', async () => {
    const s = memStore();
    const calls: string[] = [];
    const api = fakeApi({ A: record('A') }, calls);
    await prefetchSupers(['A'], s, api, s);
    await prefetchSupers(['A'], s, api, s);
    expect(calls).toEqual(['A /health', 'A /super/state', 'A /agent/chat-history?claudeId=s-A']);
    // The project's root too: the "Loading project…" wait draws from it (ProjectContext).
    expect(readKeptRoot('A', s)).toBe('/roots/A');
    expect(readKeptSuperRecord('A', s)?.session).toBe('s-A');
    expect(readKeptSuperTranscript('A', 's-A', s)).toHaveLength(2);
  });

  it('a project not handed over: its record only', async () => {
    const s = memStore();
    const calls: string[] = [];
    await prefetchSupers(['A'], s, fakeApi({ A: record('A', { enabled: false, session: null }) }, calls), s);
    expect(calls).toEqual(['A /health', 'A /super/state']);
    expect(readKeptSuperRecord('A', s)?.enabled).toBe(false);
  });

  it('a project already kept is not read again; a failed read keeps nothing', async () => {
    const s = memStore();
    keepRoot('A', '/roots/A', s);
    keepSuperRecord('A', readSuperStateView(record('A')), s);
    const calls: string[] = [];
    const api = (vault: string) => ({ get: async () => { calls.push(vault); throw new Error('busy'); } });
    await prefetchSupers(['A', 'B'], s, api as never, s);
    expect(calls).toEqual(['B', 'B']); // its root and its record, each refused
    expect(readKeptSuperRecord('B', s)).toBeNull();
    expect(readKeptRoot('B', s)).toBeNull();
  });
});

describe('end review r2 (masaustu-super-anlik)', () => {
  beforeEach(() => resetSuperPrefetchForTests());

  it('the default store is this window\'s memory: nothing is written to localStorage', () => {
    const writes: string[] = [];
    const g = globalThis as { localStorage?: unknown };
    const before = g.localStorage;
    g.localStorage = { getItem: () => null, setItem: (k: string) => { writes.push(k); } };
    try {
      keepSuperRecord('A', record('A'));
      keepSuperTranscript('A', 's-A', [entry(1)]);
      expect(readKeptSuperRecord('A')?.session).toBe('s-A');
      expect(readKeptSuperTranscript('A', 's-A')).toEqual([entry(1)]);
      expect(writes).toEqual([]);
    } finally { g.localStorage = before; }
  });

  it('the tail kept per Super stays small (every project of the drawer keeps one)', () => {
    const big = Array.from({ length: 400 }, (_, i) => entry(i, 'x'.repeat(500)));
    keepSuperTranscript('A', 's-A', big);
    expect(JSON.stringify(readKeptSuperTranscript('A', 's-A')).length).toBeLessThanOrEqual(60_000);
  });

  it('the Super\'s chat is never started on a kept record the server has not confirmed', () => {
    const surface = readFileSync(new URL('../../dashboard/src/components/sleepy/AgentSurface.tsx', import.meta.url), 'utf8');
    // The spawn waits while the shown record is the kept one's conversation.
    expect(surface).toMatch(/canSpawn && !mainHeld\) ensureSuperSession\(mainSuperState\.session\)/);
    expect(surface).toMatch(/const mainHeld = !!keptMain && !!mainSuperState && mainSuperState\.session === keptMain\.session;/);
    // The server's answer (or its failure) ends the hold; meanwhile the kept tail shows read only.
    const firstPaint = surface.slice(surface.indexOf('void fetchSuperState(scopedApi).then'), surface.indexOf('const mainHeld'));
    expect(firstPaint).toMatch(/if \(cancelled\) return;\s+(\/\/[^\n]*\n\s+)*setKeptMain\(null\);/);
    expect(surface).toMatch(/<ChildTranscript key=\{heldSession\} claudeId=\{heldSession\} kept=\{heldItems\} \/>/);
    // The stage stands while only the held conversation exists (no chat of this window yet).
    expect(surface).toMatch(/const panesLive = [^\n]*\(started \|\| !!heldSession\)/);
  });
});
