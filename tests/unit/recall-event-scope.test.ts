/**
 * Event-first retrieval (plan hafiza-yeni-yon D5, D17, C5): a turn maps to 0-2 event paths by code, a
 * confident scope takes its candidates from that subtree above a floor with no count cap, confidence and
 * recency re-rank, superseded and core ids are never candidates, and lineage turns get their chain.
 * Fixture vaults and records: fictional.
 */
import { mkdirSync as mkdirForMark } from 'node:fs';
import { join as joinForMark } from 'node:path';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';

/** This suite expects the new memory (plan hafiza-v2-ayar): its brain carries the V2 mark. */
function markMemoryV2(contextRoot: string): void {
  mkdirForMark(joinForMark(contextRoot, 'core'), { recursive: true });
  writeMemoryV2Mark(contextRoot, { by: 'test' });
}
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildCorpusCached } from '../../src/lib/recall-corpus-cache.js';
import { docKey, type CorpusDoc } from '../../src/lib/recall.js';
import { judgeShortlist } from '../../src/lib/recall-judged.js';
import {
  LAST_EVENT_ONLY, SCOPE_CONFIDENT, SCOPE_KEEP_STRONG, chainLines, eventsForTurn, excludedDoc, isLineageTurn,
  rankWeight, scopedShortlist, type ScopeRecord,
} from '../../src/lib/recall-scope.js';
import { foldRecords, type RecordEvent } from '../../src/lib/records-store.js';

vi.mock('../../src/lib/embeddings/embedder.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/embeddings/embedder.js')>()),
  embeddingsAvailable: vi.fn(async () => false),
  embedQuery: vi.fn(async () => null),
  isEmbedModelDownloaded: vi.fn(() => false),
}));

const NOW = new Date('2026-12-14T10:00:00Z');

const INDEX: ScopeRecord[] = [
  { id: 'r1', title: 'Button colour tokens come from the theme', paths: ['design/ui'] },
  { id: 'r2', title: 'Modal spacing uses the 4px grid', paths: ['design/ui'] },
  { id: 'r3', title: 'Publish to npm with the next tag first', paths: ['engineering/release'] },
  { id: 'r4', title: 'Release notes name every user visible change', paths: ['engineering/release'] },
  { id: 'r5', title: 'Tests run in a temp vault with a fake home', paths: ['engineering/test'] },
  { id: 'r6', title: 'Old modal rule', paths: ['design/ui'], status: 'superseded' },
];

describe('eventsForTurn', () => {
  it('maps a turn to its event path with confidence', () => {
    const s = eventsForTurn('change the button colour tokens on the modal', null, INDEX);
    expect(s.paths).toEqual(['design/ui']);
    expect(s.confidence).toBeGreaterThanOrEqual(SCOPE_CONFIDENT);
  });

  it('finds no path for a turn about nothing tagged, and none in an untagged vault', () => {
    expect(eventsForTurn('good morning, how are you', null, INDEX)).toEqual({ paths: [], confidence: 0 });
    expect(eventsForTurn('change the button colour tokens', null, [])).toEqual({ paths: [], confidence: 0 });
  });

  it('a single shared word is not enough to be confident', () => {
    const s = eventsForTurn('the button', null, INDEX);
    expect(s.paths).toEqual(['design/ui']);
    expect(s.confidence).toBeLessThan(SCOPE_CONFIDENT);
  });

  it('the last guided event raises a path it agrees with, and alone never narrows', () => {
    const plain = eventsForTurn('the button', null, INDEX);
    const guided = eventsForTurn('the button', 'design/ui', INDEX);
    expect(guided.confidence).toBeGreaterThan(plain.confidence);
    const only = eventsForTurn('good morning', 'engineering/release', INDEX);
    expect(only).toEqual({ paths: ['engineering/release'], confidence: LAST_EVENT_ONLY });
    expect(only.confidence).toBeLessThan(SCOPE_CONFIDENT);
  });

  it('a last event on another path joins as the second path', () => {
    const s = eventsForTurn('change the button colour tokens on the modal', 'engineering/release', INDEX);
    expect(s.paths).toEqual(['design/ui', 'engineering/release']);
  });

  it('two near-tied leaves of one root collapse to the root', () => {
    const idx: ScopeRecord[] = [
      { id: 'a', title: 'Parser keeps quoted commas', paths: ['engineering/code'] },
      { id: 'b', title: 'Parser keeps quoted commas in fixtures', paths: ['engineering/test'] },
      { id: 'c', title: 'Email signature', paths: ['writing/email'] },
    ];
    const s = eventsForTurn('parser quoted commas', null, idx);
    expect(s.paths).toEqual(['engineering']);
  });

  it('ignores superseded records and unknown paths', () => {
    const idx: ScopeRecord[] = [
      { id: 'x', title: 'Kiwi deploy window', paths: ['engineering/release'], status: 'superseded' },
      { id: 'y', title: 'Kiwi deploy window', paths: ['nowhere/at-all'] },
    ];
    expect(eventsForTurn('kiwi deploy window', null, idx).paths).toEqual([]);
  });

  it('stays under 30 ms on a large index', () => {
    const big: ScopeRecord[] = [];
    const leaves = ['design/ui', 'design/ux', 'engineering/code', 'engineering/test', 'engineering/release', 'writing/docs'];
    for (let i = 0; i < 600; i++) big.push({ id: `r${i}`, title: `Record ${i} about widget ${i % 37} and flow ${i % 11}`, paths: [leaves[i % leaves.length]!] });
    // Each run gets a fresh copy, so the index is built again every time (the memo is per array).
    // One warm-up run first (module JIT), then the best of 7: the code's own cost, not a pause the
    // rest of a loaded test run put into one sample (39.7 ms seen in the full suite for ~4 ms of work).
    eventsForTurn('widget 12 flow 3 needs a new colour', 'design/ui', big.slice());
    const times: number[] = [];
    for (let n = 0; n < 7; n++) {
      const copy = big.slice();
      const t0 = performance.now();
      eventsForTurn('widget 12 flow 3 needs a new colour', 'design/ui', copy);
      times.push(performance.now() - t0);
    }
    expect(Math.min(...times)).toBeLessThan(30);
  });
});

// ─── scopedShortlist on fictional docs ──────────────────────────────────────

function doc(key: string, o: { paths?: string[]; id?: string; type?: string; confidence?: number; lastConfirmedAt?: string } = {}): CorpusDoc {
  const [type, slug] = key.split('/') as [string, string];
  return {
    type, slug, relPath: `knowledge/${slug}.md`, title: slug,
    ...(o.paths ? {
      memory: {
        id: o.id ?? `file:knowledge/${slug}.md`, type: o.type ?? 'reference', scope: 'project', paths: o.paths, severity: 'normal',
        ...(o.confidence !== undefined ? { confidence: o.confidence } : {}),
        ...(o.lastConfirmedAt ? { lastConfirmedAt: o.lastConfirmedAt } : {}),
      },
    } : {}),
  } as unknown as CorpusDoc;
}

const UI = { paths: ['design/ui'], confidence: 1 };

describe('scopedShortlist', () => {
  it('a confident scope takes the subtree above the floor, keeps the strongest few, drops sibling tasks', () => {
    const docs = new Map<string, CorpusDoc>();
    const scores = new Map<string, number>();
    const add = (d: CorpusDoc, s: number) => { docs.set(docKey(d), d); scores.set(docKey(d), s); };
    add(doc('knowledge/button', { paths: ['design/ui'] }), 9);
    add(doc('knowledge/modal', { paths: ['design/ui'] }), 5);
    add(doc('knowledge/faint', { paths: ['design/ui'] }), 1); // below 0.3 x 9
    add(doc('knowledge/release', { paths: ['engineering/release'] }), 8);
    const tasks = Array.from({ length: 8 }, (_, i) => doc(`task/fix-button-${i}`));
    tasks.forEach((t, i) => add(t, 10 - i));
    const baseKeys = [...tasks.map(docKey), 'knowledge/release', 'knowledge/button', 'knowledge/modal', 'knowledge/faint'];
    const r = scopedShortlist({
      base: { keys: baseKeys, strong: baseKeys.slice(0, 3) }, scores, docs, scope: UI, fold: null, coreIds: new Set(), lineage: false, now: NOW,
    });
    expect(r.scoped).toBe(true);
    expect(r.keys.slice(0, 2)).toEqual(['knowledge/button', 'knowledge/modal']);
    expect(r.keys).not.toContain('knowledge/faint');
    expect(r.keys).not.toContain('knowledge/release');
    const kept = r.keys.filter((k) => k.startsWith('task/'));
    expect(kept).toEqual(baseKeys.slice(0, SCOPE_KEEP_STRONG));
    expect(r.strong).toEqual(expect.arrayContaining(['knowledge/button']));
  });

  it('has no count cap inside the subtree', () => {
    const docs = new Map<string, CorpusDoc>();
    const scores = new Map<string, number>();
    for (let i = 0; i < 60; i++) {
      const d = doc(`knowledge/ui-${i}`, { paths: ['design/ui'] });
      docs.set(docKey(d), d);
      scores.set(docKey(d), 5 + (i % 3));
    }
    const r = scopedShortlist({ base: { keys: [], strong: [] }, scores, docs, scope: UI, fold: null, coreIds: new Set(), lineage: false, now: NOW });
    expect(r.keys).toHaveLength(60);
  });

  it('re-ranks by confidence and recency at an equal score', () => {
    const docs = new Map<string, CorpusDoc>();
    const scores = new Map<string, number>();
    const weak = doc('knowledge/weak', { paths: ['design/ui'], id: 'r-weak', confidence: 0.3, lastConfirmedAt: '2025-01-01T00:00:00Z' });
    const sure = doc('knowledge/sure', { paths: ['design/ui'], id: 'r-sure', confidence: 0.95, lastConfirmedAt: '2026-12-13T00:00:00Z' });
    for (const d of [weak, sure]) { docs.set(docKey(d), d); scores.set(docKey(d), 4); }
    expect(rankWeight(sure, NOW)).toBeGreaterThan(rankWeight(weak, NOW));
    const r = scopedShortlist({ base: { keys: ['knowledge/weak', 'knowledge/sure'], strong: [] }, scores, docs, scope: UI, fold: null, coreIds: new Set(), lineage: false, now: NOW });
    expect(r.keys).toEqual(['knowledge/sure', 'knowledge/weak']);
  });

  it('never lists a superseded or core record, scoped or not', () => {
    const fold = foldRecords([
      { eid: 'e1', id: 'r-old', ev: 'write', at: '2026-12-01T00:00:00Z', by: 'agent', kind: 'value', text: 'Button radius: 4px' },
      { eid: 'e2', id: 'r-new', ev: 'write', at: '2026-12-02T00:00:00Z', by: 'agent', kind: 'value', text: 'Button radius: 6px', supersedes: 'r-old', because: 'softer look' },
      { eid: 'e3', id: 'b-bullet0001', ev: 'supersede', at: '2026-12-03T00:00:00Z', by: 'agent', successor: 'r-new' },
    ] as RecordEvent[]);
    const old = doc('knowledge/old', { paths: ['design/ui'], id: 'r-old' });
    const bullet = doc('memory/bullet', { paths: ['design/ui'], id: 'b-bullet0001' });
    const inCore = doc('knowledge/core', { paths: ['design/ui'], id: 'r-core' });
    const live = doc('knowledge/live', { paths: ['design/ui'], id: 'r-new' });
    expect(excludedDoc(old, fold, new Set())).toBe(true);
    expect(excludedDoc(bullet, fold, new Set())).toBe(true);
    expect(excludedDoc(inCore, fold, new Set(['r-core']))).toBe(true);
    expect(excludedDoc(live, fold, new Set(['r-core']))).toBe(false);
    const docs = new Map([old, bullet, inCore, live].map((d) => [docKey(d), d]));
    const scores = new Map([...docs.keys()].map((k) => [k, 5]));
    const keys = [...docs.keys()];
    for (const scope of [UI, { paths: [], confidence: 0 }]) {
      const r = scopedShortlist({ base: { keys, strong: keys }, scores, docs, scope, fold, coreIds: new Set(['r-core']), lineage: false, now: NOW });
      expect(r.keys).toEqual(['knowledge/live']);
      expect(r.strong).toEqual(['knowledge/live']);
    }
  });

  it('a confident scope with nothing above the floor falls back to the base list', () => {
    const t = doc('task/a');
    const docs = new Map([[docKey(t), t]]);
    const r = scopedShortlist({ base: { keys: ['task/a'], strong: ['task/a'] }, scores: new Map([['task/a', 3]]), docs, scope: UI, fold: null, coreIds: new Set(), lineage: false, now: NOW });
    expect(r).toMatchObject({ keys: ['task/a'], strong: ['task/a'], scoped: false });
  });
});

// ─── Lineage (D17) ──────────────────────────────────────────────────────────

const CHAIN_EVENTS: RecordEvent[] = [
  { eid: 'e1', id: 'r-60', ev: 'write', at: '2026-11-01T00:00:00Z', by: 'agent', kind: 'value', text: 'Sleep trigger: 60' },
  { eid: 'e2', id: 'r-80', ev: 'write', at: '2026-11-20T00:00:00Z', by: 'agent', kind: 'value', text: 'Sleep trigger: 80', supersedes: 'r-60', because: 'too many sleeps a day' },
  { eid: 'e3', id: 'r-100', ev: 'write', at: '2026-12-10T00:00:00Z', by: 'agent', kind: 'value', text: 'Sleep trigger: 100', supersedes: 'r-80', because: 'the score now counts written work' },
];

describe('lineage', () => {
  it('recognises lineage turns in his languages', () => {
    for (const t of ['Neden 100 oldu?', 'Buraya nasıl vardık', 'önce ne denedik', 'why is the trigger 100', 'how did we get here']) expect(isLineageTurn(t)).toBe(true);
    for (const t of ['fix the button', 'sleep trigger 100 yap']) expect(isLineageTurn(t)).toBe(false);
  });

  it('chainLines: newest first, one line per link, with why each was dropped', () => {
    const fold = foldRecords(CHAIN_EVENTS);
    expect(chainLines(fold, 'r-100')).toEqual([
      'now: Sleep trigger: 100 (since 2026-12-10)',
      'before: Sleep trigger: 80 (dropped: the score now counts written work) [2026-11-20]',
      'before: Sleep trigger: 60 (dropped: too many sleeps a day) [2026-11-01]',
    ]);
    expect(chainLines(fold, 'r-60')).toEqual([]);
  });

  it('visits each id once on a cycle', () => {
    const fold = foldRecords([
      { eid: 'a', id: 'r-a', ev: 'write', at: '2026-12-01T00:00:00Z', by: 'agent', kind: 'decision', text: 'Use A', supersedes: 'r-b' },
      { eid: 'b', id: 'r-b', ev: 'write', at: '2026-12-02T00:00:00Z', by: 'agent', kind: 'decision', text: 'Use B', supersedes: 'r-a' },
    ] as RecordEvent[]);
    expect(chainLines(fold, 'r-b').length).toBeLessThanOrEqual(2);
  });

  it('a lineage turn or a decision record gets its chain; a plain fact on a plain turn does not', () => {
    const fold = foldRecords(CHAIN_EVENTS);
    const value = doc('knowledge/record#r-100', { paths: ['engineering/agents'], id: 'r-100' });
    const decision = doc('knowledge/record#r-100d', { paths: ['engineering/agents'], id: 'r-100', type: 'decision' });
    for (const [d, lineage, want] of [[value, false, false], [value, true, true], [decision, false, true]] as const) {
      const k = docKey(d);
      const r = scopedShortlist({ base: { keys: [k], strong: [k] }, scores: new Map([[k, 2]]), docs: new Map([[k, d]]), scope: { paths: [], confidence: 0 }, fold, coreIds: new Set(), lineage, now: NOW });
      expect(r.chains.has(k)).toBe(want);
      if (want) expect(r.chains.get(k)![0]).toBe('now: Sleep trigger: 100 (since 2026-12-10)');
    }
  });
});

// ─── judgeShortlist on a tagged vault ───────────────────────────────────────

describe('judgeShortlist with an event scope', () => {
  let dir: string;
  let root: string;
  const prevHome = process.env.HOME;

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'dc-event-scope-')));
    process.env.HOME = join(dir, 'home');
    mkdirSync(process.env.HOME, { recursive: true });
    root = join(dir, 'proj', '_dream_context');
    for (const d of ['knowledge', 'state']) mkdirSync(join(root, d), { recursive: true });
    markMemoryV2(root);
    const md = (rel: string, fm: string, body: string) => writeFileSync(join(root, rel), `---\n${fm}\n---\n${body}\n`);
    md('knowledge/button-colour-tokens.md', 'name: Button colour tokens\ndescription: where button colours come from\npaths: [design/ui]', '## Tokens\nbutton colour tokens come from the theme file');
    md('knowledge/modal-spacing.md', 'name: Modal spacing\ndescription: modal paddings\npaths: [design/ui]', '## Spacing\nmodal spacing uses the 4px grid; button colour tokens sit in the bottom row');
    md('knowledge/release-flow.md', 'name: Release flow\ndescription: how we publish\npaths: [engineering/release]', '## Publish\nnpm publish with the next tag');
    for (let i = 0; i < 8; i++) {
      md(`state/fix-button-colour-${i}.md`, `id: task_B${i}\nname: Fix button colour ${i}\ndescription: button colour tokens wrong on screen ${i}\nstatus: in_progress`, `## Why\nbutton colour tokens wrong on the modal ${i}`);
    }
  });
  afterAll(() => {
    process.env.HOME = prevHome;
    rmSync(dir, { recursive: true, force: true });
  });

  it('a confident turn keeps the subtree and only the strongest siblings', async () => {
    const corpus = buildCorpusCached(root);
    const Q = 'button colour tokens on the modal';
    const base = await judgeShortlist(Q, null, corpus, root, { now: NOW });
    const turn = await judgeShortlist(Q, null, corpus, root, { now: NOW, turn: true });
    expect(turn.scope?.paths).toEqual(['design/ui']);
    expect(turn.scope?.scoped).toBe(true);
    expect(turn.keys).toEqual(expect.arrayContaining(['knowledge/button-colour-tokens', 'knowledge/modal-spacing']));
    const tasks = (keys: string[]) => keys.filter((k) => k.startsWith('task/')).length;
    expect(tasks(base.keys)).toBe(8);
    expect(tasks(turn.keys)).toBeLessThanOrEqual(SCOPE_KEEP_STRONG);
    expect(turn.docs.map(([k]) => k)).toEqual(turn.keys);
  });

  it('an agent search (no turn) is never scoped', async () => {
    const corpus = buildCorpusCached(root);
    const s = await judgeShortlist('button colour tokens on the modal', null, corpus, root, { now: NOW });
    expect(s.scope).toBeUndefined();
  });
});
