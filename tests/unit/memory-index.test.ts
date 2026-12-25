import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { MemoryRecord } from '../../src/lib/memory-record.js';

/**
 * Lane B's modules (person gate, rule channel, sidecar reader) are mocked with the contract's
 * signatures and behaviour: only the gate's person data is ever returned.
 */
const state = vi.hoisted(() => ({
  rules: [] as MemoryRecord[],
  tags: new Map<string, { file: string; paths?: string[]; severity?: string; always?: boolean; at: string; removed?: true }>(),
  gate: null as string | null,
}));

vi.mock('../../src/lib/memory-rules-channel.js', () => ({
  readRuleRecords: (_root: string, gate: string | null) =>
    state.rules.filter((r) => !r.scope.startsWith('person:') || r.scope === `person:${gate}`),
}));
vi.mock('../../src/lib/memory-tags.js', () => ({
  MEMORY_TAGS_REL: 'core/memory-tags.json',
  readMemoryTags: (_root: string, gate: string | null) => new Map([...state.tags].filter(([, t]) =>
    !t.removed && (!t.file.startsWith('people/') || t.file === `people/${gate}.md`))),
}));
vi.mock('../../src/lib/person-gate.js', () => ({
  personGate: () => state.gate,
  closedGateLine: () => null,
}));

// The setup files load `memory-index.js` and its readers before the mocks above (capacity → heat → …),
// and it would keep the real ones: load the modules below afresh.
vi.resetModules();
const {
  buildMemoryIndex, bumpMemoryIndexKey, eventCounts, hasTaggedRecord, recordsForPaths, resetMemoryIndexMemo,
} = await import('../../src/lib/memory-index.js');
const { bulletId } = await import('../../src/lib/memory-record.js');
const { buildCorpus, docKey, docMemory } = await import('../../src/lib/recall.js');
const { runMemoryIndex, memoryIndexLines } = await import('../../src/cli/commands/memory.js');
const { checkMemoryIndex } = await import('../../src/cli/commands/doctor.js');
const { loadPatterns } = await import('../../src/lib/patterns.js');

let base: string;
let root: string;
let home: string;

function write(rel: string, body: string): void {
  const file = join(root, rel);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, body);
}

function rule(id: string, o: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id, title: `Rule ${id}`, key: `rule-${id}`, paths: [], unknownPaths: [], loadWhen: 'as today', type: 'rule', scope: 'project',
    learnedBy: 'person:ayla-test', severity: 'high', always: false, links: [], source: { file: 'core/RULES.json', anchor: id },
    status: 'active', text: `rule ${id} text about zebra fencing`, eventLoaded: false, ...o,
  };
}

const SOUL = [
  '---', 'name: acme', 'type: soul', '---', '',
  '## Project Identity', '',
  '- **Acme** ships quokka telemetry.',
  '- Second identity line about wombats.', '',
  '## Rules', '',
  '- **Never** push without tests.',
  '- **Never** deploy on a Friday.', '',
].join('\n');

const ACME = bulletId('core/0.soul.md', 'Project Identity', 'acme', 0);
const NEVER0 = bulletId('core/0.soul.md', 'Rules', 'never', 0);
const NEVER1 = bulletId('core/0.soul.md', 'Rules', 'never', 1);

function seedVault(): void {
  write('core/0.soul.md', SOUL);
  write('core/2.memory.md', '---\nname: memory\n---\n\n## Active Memory\n\n- [2026-01-01] Decided wombat caching.\n- [2026-01-02] ★★★ Decided axolotl storage.\n');
  write('core/6.system_flow.md', '---\nname: System Flow\n---\n\nDebt means the axolotl sleeps.\n');
  write('core/RULES.md', '---\nname: Learned rules\ngenerated: true\n---\n\n# Learned rules\n');
  write('people/ayla-test.md', '---\nname: ayla-test\n---\n\n## Identity\n\n- Ayla owns design.\n\n## Preferences\n\n- Short answers.\n');
  write('people/kerem-test.md', '---\nname: kerem-test\n---\n\n## Identity\n\n- Kerem owns payments.\n');
  write('people/ayla-test/rules.md', '---\ngenerated: true\n---\n\nview\n');
  write('knowledge/foo.md', '---\nname: Foo\npaths: [engineering/code]\n---\n\nFoo body about lemurs.\n');
  write('knowledge/bar.md', '---\nname: Bar\npaths: [design/nope]\n---\n\nBar body.\n');
  write('knowledge/patterns/design.md', '---\nname: Design\n---\n\n## UI\n\nUse tokens.\n');
  write('knowledge/patterns/learned-rules.md', '---\nname: Learned rules\ngenerated: true\n---\n\n# Learned rules\n\n- **Rule p1** (`p1`)\n');
  write('knowledge/archive/old.md', '---\nname: Old\n---\n\nOld body.\n');
  write('knowledge/features/feat.md', '---\nname: Feat\ntype: feature\n---\n\nFeature body.\n');
  state.rules = [
    rule('p1', { paths: ['engineering/release'], eventLoaded: true }),
    rule('a1', { scope: 'person:ayla-test', source: { file: 'people/ayla-test/rules.json' } }),
    rule('al', { always: true, severity: 'critical', paths: ['communication/owner'], eventLoaded: true }),
  ];
  state.tags = new Map([[ACME, { file: 'core/0.soul.md', paths: ['design/ux'], at: '2026-12-01T00:00:00Z' }]]);
  state.gate = 'ayla-test';
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'dc-memidx-')));
  root = join(base, '_dream_context');
  home = join(base, 'home');
  mkdirSync(join(root, 'core'), { recursive: true });
  mkdirSync(home, { recursive: true });
  state.rules = [];
  state.tags = new Map();
  state.gate = null;
  resetMemoryIndexMemo();
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('buildMemoryIndex (AC1)', () => {
  it('returns one record per memory, no generated view, no other person', () => {
    seedVault();
    const { records } = buildMemoryIndex(root, { gate: 'ayla-test', home });
    const ids = records.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(records).toHaveLength(4 + 2 + 2 + 3 + 6);
    const files = new Set(records.map((r) => r.source.file));
    expect([...files].some((f) => f.includes('kerem-test'))).toBe(false);
    expect(files.has('core/RULES.md')).toBe(false);
    expect(files.has('knowledge/patterns/learned-rules.md')).toBe(false);
    expect(files.has('people/ayla-test/rules.md')).toBe(false);
    expect(ids).toEqual(expect.arrayContaining([
      ACME, NEVER0, NEVER1, 'p1', 'a1', 'al',
      'file:core/6.system_flow.md', 'file:knowledge/foo.md', 'file:knowledge/bar.md',
      'file:knowledge/patterns/design.md', 'file:knowledge/archive/old.md', 'file:knowledge/features/feat.md',
    ]));
    for (const r of records) {
      expect(r.title).toBeTruthy();
      expect(r.key).toBeTruthy();
      expect(r.loadWhen).toBeTruthy();
      expect(r.eventLoaded).toBe(r.paths.length > 0);
    }
  });

  it('derives type, scope, severity and status per the build notes', () => {
    seedVault();
    const by = new Map(buildMemoryIndex(root, { gate: 'ayla-test', home }).records.map((r) => [r.id, r]));
    expect(by.get(ACME)).toMatchObject({ type: 'identity', scope: 'project', paths: ['design/ux'], eventLoaded: true });
    expect(by.get(NEVER0)).toMatchObject({ type: 'rule', scope: 'project' });
    const mem = [...by.values()].filter((r) => r.source.file === 'core/2.memory.md');
    expect(mem.map((r) => r.type)).toEqual(['decision', 'decision']);
    expect(mem[1]!.severity).toBe('critical');
    const ayla = [...by.values()].filter((r) => r.source.file === 'people/ayla-test.md');
    expect(ayla.every((r) => r.type === 'identity' && r.scope === 'person:ayla-test')).toBe(true);
    expect(by.get('file:knowledge/patterns/design.md')!.type).toBe('pattern');
    expect(by.get('file:knowledge/archive/old.md')).toMatchObject({ type: 'reference', severity: 'low', status: 'archived' });
    expect(by.get('file:knowledge/foo.md')).toMatchObject({ paths: ['engineering/code'], severity: 'normal' });
  });

  it('keeps an unknown leaf apart: untagged, listed, never event-loaded (AC8)', () => {
    seedVault();
    const { records, notes } = buildMemoryIndex(root, { gate: 'ayla-test', home });
    const bar = records.find((r) => r.id === 'file:knowledge/bar.md')!;
    expect(bar).toMatchObject({ paths: [], unknownPaths: ['design/nope'], eventLoaded: false });
    expect(notes.some((n) => n.includes('design/nope'))).toBe(true);
    const counts = eventCounts(records);
    expect(counts.untagged).toBe(records.filter((r) => r.status === 'active' && r.paths.length === 0).length);
    expect(counts.perRoot.engineering).toBe(2);
    expect(counts.perRoot.design).toBe(1);
    expect(counts.perRoot.communication).toBe(1);
  });

  it('another gate sees its own person file and nothing of the first', () => {
    seedVault();
    const { records } = buildMemoryIndex(root, { gate: 'kerem-test', home });
    const files = records.map((r) => r.source.file);
    expect(files).toContain('people/kerem-test.md');
    expect(files.some((f) => f.includes('ayla-test'))).toBe(false);
    expect(records.some((r) => r.scope === 'person:ayla-test')).toBe(false);
    const none = buildMemoryIndex(root, { gate: null, home }).records;
    expect(none.some((r) => r.source.file.startsWith('people/'))).toBe(false);
  });

  it('bullet ids are stable across builds and across reordering unrelated bullets', () => {
    seedVault();
    const ids1 = buildMemoryIndex(root, { gate: 'ayla-test', home }).records.map((r) => r.id);
    const ids2 = buildMemoryIndex(root, { gate: 'ayla-test', home }).records.map((r) => r.id);
    expect(ids2).toEqual(ids1);
    write('core/0.soul.md', SOUL
      .replace('- **Acme** ships quokka telemetry.\n- Second identity line about wombats.', '- Second identity line about wombats.\n- A brand new line.\n- **Acme** ships quokka telemetry.'));
    const ids3 = buildMemoryIndex(root, { gate: 'ayla-test', home }).records.map((r) => r.id);
    for (const id of [ACME, NEVER0, NEVER1]) expect(ids3).toContain(id);
  });

  it('rejects a symlinked file and never throws on a missing vault', () => {
    seedVault();
    const outside = join(base, 'secret.md');
    writeFileSync(outside, '---\nname: Secret\n---\n\nsecret text\n');
    symlinkSync(outside, join(root, 'knowledge', 'leak.md'));
    const { records } = buildMemoryIndex(root, { gate: 'ayla-test', home });
    expect(records.some((r) => r.text.includes('secret text'))).toBe(false);
    expect(buildMemoryIndex(join(base, 'nope'), { gate: null }).records).toEqual([]);
  });

  it('hasTaggedRecord sees the sidecar, a rule store and frontmatter; false on an untagged vault', () => {
    write('core/0.soul.md', SOUL);
    write('knowledge/bar.md', '---\nname: Bar\npaths: [design/nope]\n---\n\nBar.\n');
    expect(hasTaggedRecord(root, { gate: null, home })).toBe(false);
    write('knowledge/foo.md', '---\nname: Foo\npaths: [engineering/code]\n---\n\nFoo.\n');
    expect(hasTaggedRecord(root, { gate: null, home })).toBe(true);
    rmSync(join(root, 'knowledge', 'foo.md'));
    state.rules = [rule('p1', { paths: ['engineering/release'], eventLoaded: true })];
    expect(hasTaggedRecord(root, { gate: null, home })).toBe(true);
    state.rules = [];
    state.tags = new Map([[ACME, { file: 'core/0.soul.md', paths: ['design/ux'], at: 'x' }]]);
    expect(hasTaggedRecord(root, { gate: null, home })).toBe(true);
  });
});

describe('recordsForPaths', () => {
  it('answers by whole-segment prefix in decision 10 order, and a bump refreshes it', () => {
    seedVault();
    const opts = { gate: 'ayla-test', home };
    expect(recordsForPaths(root, ['engineering'], opts).map((r) => r.id)).toEqual(['p1', 'file:knowledge/foo.md']);
    expect(recordsForPaths(root, ['engineering/code'], opts).map((r) => r.id)).toEqual(['file:knowledge/foo.md']);
    expect(recordsForPaths(root, ['communication/owner'], opts).map((r) => r.id)).toEqual(['al']);
    expect(recordsForPaths(root, ['design/nope'], opts)).toEqual([]);
    expect(recordsForPaths(root, ['design'], opts).map((r) => r.id)).toEqual([ACME]);
    // A store change the source signature cannot see: stale until the key is bumped.
    state.rules = [...state.rules, rule('p2', { paths: ['engineering/release'], eventLoaded: true, severity: 'critical' })];
    expect(recordsForPaths(root, ['engineering/release'], opts).map((r) => r.id)).toEqual(['p1']);
    bumpMemoryIndexKey(root, home);
    expect(recordsForPaths(root, ['engineering/release'], opts).map((r) => r.id)).toEqual(['p2', 'p1']);
  });
});

describe('memory index CLI', () => {
  it('filters by path, type and untagged; refuses an unknown path with the tree', () => {
    seedVault();
    const all = runMemoryIndex(root, { home });
    if ('error' in all) throw new Error(all.error);
    const untagged = runMemoryIndex(root, { untagged: true, home });
    if ('error' in untagged) throw new Error(untagged.error);
    expect(untagged.records.map((r) => r.id).sort()).toEqual(
      all.records.filter((r) => ![ACME, 'p1', 'al', 'file:knowledge/foo.md'].includes(r.id)).map((r) => r.id).sort(),
    );
    expect(untagged.records.map((r) => r.id)).toContain('file:knowledge/bar.md');
    const eng = runMemoryIndex(root, { path: 'engineering', home });
    if ('error' in eng) throw new Error(eng.error);
    expect(eng.records.map((r) => r.id).sort()).toEqual(['file:knowledge/foo.md', 'p1']);
    const pat = runMemoryIndex(root, { type: 'pattern', home });
    if ('error' in pat) throw new Error(pat.error);
    expect(pat.records.map((r) => r.id)).toEqual(['file:knowledge/patterns/design.md']);
    const bad = runMemoryIndex(root, { path: 'design/nope', home });
    expect('error' in bad && bad.error).toContain('engineering/ code');
    expect('error' in runMemoryIndex(root, { type: 'nope', home })).toBe(true);
    const lines = memoryIndexLines(all.records);
    expect(lines.find((l) => l.startsWith('file:knowledge/bar.md'))).toContain('untagged (unknown: design/nope)');
    expect(lines.find((l) => l.startsWith(`${ACME} `))).toContain('identity  project  design/ux  Acme');
  });
});

describe('doctor: memory index', () => {
  it('lists unknown paths and orphan tags of files this machine indexes, silent on a clean vault', () => {
    write('core/0.soul.md', SOUL);
    expect(checkMemoryIndex(root, home)).toEqual([]);
    seedVault();
    state.tags.set('b-0000000000', { file: 'core/0.soul.md', paths: ['design/ui'], at: 'x' });
    state.tags.set('b-1111111111', { file: 'people/kerem-test.md', paths: ['design/ui'], at: 'x' });
    const out = checkMemoryIndex(root, home);
    const text = out.map((r) => r.message).join('\n');
    expect(text).toContain('design/nope');
    expect(text).toContain('b-0000000000');
    expect(text).not.toContain('b-1111111111');
  });
});

describe('recall corpus and the memory layer (decision 4, AC2)', () => {
  function untaggedVault(): void {
    write('core/0.soul.md', SOUL);
    write('core/2.memory.md', '---\nname: memory\n---\n\n## Active Memory\n\n- [2026-01-01] Decided wombat caching.\n');
    write('core/6.system_flow.md', '---\nname: System Flow\n---\n\nDebt means the axolotl sleeps.\n');
    write('knowledge/patterns/learned-rules.md', '---\nname: Learned rules\ngenerated: true\n---\n\n# Learned rules\n\n- **Rule p1**\n');
    write('knowledge/bar.md', '---\nname: Bar\npaths: [design/nope]\n---\n\nBar body.\n');
    write('knowledge/plain.md', '---\nname: Plain\n---\n\nPlain body.\n');
    state.rules = [rule('p1'), rule('al', { always: true })];
    state.gate = 'ayla-test';
  }

  it('with zero tagged records the corpus is today\'s: whole soul, the view, no rule docs, no record fields', () => {
    untaggedVault();
    const docs = buildCorpus(root);
    const keys = docs.map(docKey).sort();
    expect(keys).toEqual(expect.arrayContaining(['core/0.soul', 'core/6.system_flow', 'knowledge/learned-rules', 'knowledge/plain', 'knowledge/bar']));
    expect(keys.some((k) => k.includes('#b-') || k.includes('rule#'))).toBe(false);
    const soul = docs.find((d) => docKey(d) === 'core/0.soul')!;
    expect(soul.body).toContain('Never** deploy on a Friday.');
    expect(docs.every((d) => d.memory === undefined)).toBe(true);
    // Only a file that writes `paths` carries them (the unknown leaf: kept verbatim, no known path).
    expect(docs.filter((d) => d.memPaths).map(docKey)).toEqual(['knowledge/bar']);
    expect(docMemory(docs.find((d) => docKey(d) === 'knowledge/bar')!)!.paths).toEqual([]);
    expect(docMemory(docs.find((d) => docKey(d) === 'knowledge/plain')!)).toBeNull();
    // Same docs whatever the channel subset: the layer stays off.
    expect(buildCorpus(root, { types: ['core'] }).map(docKey).sort()).toEqual(['core/0.soul', 'core/6.system_flow']);
  });

  it('a zero-tag build equals itself with the gate closed and the rule stores empty (no store read changes it)', () => {
    untaggedVault();
    const strip = (ds: ReturnType<typeof buildCorpus>) => ds.map((d) => [docKey(d), d.title, d.body, d.relPath, d.level]);
    const a = strip(buildCorpus(root));
    state.rules = [];
    state.gate = null;
    resetMemoryIndexMemo();
    expect(strip(buildCorpus(root))).toEqual(a);
  });

  it('once a record is tagged: soul per bullet, views out, non-always active rules in, no other person', () => {
    untaggedVault();
    state.rules = [
      rule('p1'),
      rule('al', { always: true }),
      rule('old', { status: 'superseded' }),
      rule('a1', { scope: 'person:ayla-test', source: { file: 'people/ayla-test/rules.json' } }),
      rule('k1', { scope: 'person:kerem-test', source: { file: 'people/kerem-test/rules.json' } }),
      rule('m1', { scope: 'member', source: { file: 'member:writer' } }),
    ];
    state.tags = new Map([[ACME, { file: 'core/0.soul.md', paths: ['design/ux'], at: 'x' }]]);
    const docs = buildCorpus(root);
    const keys = docs.map(docKey);
    expect(keys).not.toContain('core/0.soul');
    expect(keys).not.toContain('knowledge/learned-rules');
    expect(keys).toContain(`core/0.soul#${ACME}`);
    expect(keys).toContain(`core/0.soul#${NEVER1}`);
    expect(keys).toContain('knowledge/rule#p1');
    expect(keys).toContain('knowledge/rule#a1');
    expect(keys).not.toContain('knowledge/rule#al');
    expect(keys).not.toContain('knowledge/rule#old');
    expect(keys).not.toContain('knowledge/rule#k1');
    expect(keys).not.toContain('knowledge/rule#m1');
    const acme = docs.find((d) => docKey(d) === `core/0.soul#${ACME}`)!;
    expect(acme.relPath).toBe('core/0.soul.md');
    expect(docMemory(acme)).toMatchObject({ id: ACME, type: 'identity', paths: ['design/ux'] });
    expect(docs.find((d) => docKey(d) === 'knowledge/rule#a1')!.cloudOptOut).toBe(true);
    expect(keys.filter((k) => k.startsWith('memory/'))).toHaveLength(1);
  });

  it('a frontmatter tag alone turns the layer on', () => {
    untaggedVault();
    state.rules = [rule('p1')];
    write('knowledge/plain.md', '---\nname: Plain\npaths: [writing/docs]\n---\n\nPlain body.\n');
    const keys = buildCorpus(root).map(docKey);
    expect(keys).toContain('knowledge/rule#p1');
    expect(keys).not.toContain('core/0.soul');
  });
});

describe('patterns carry their paths', () => {
  it('reads frontmatter paths onto the pattern, absent when none', () => {
    write('knowledge/patterns/design.md', '---\nname: Design\npaths: [design/ui, design/ux]\n---\n\nUse tokens.\n');
    write('knowledge/patterns/plain.md', '---\nname: Plain\n---\n\nBody.\n');
    const p = new Map(loadPatterns(root).map((x) => [x.slug, x]));
    expect(p.get('design')!.paths).toEqual(['design/ui', 'design/ux']);
    expect('paths' in p.get('plain')!).toBe(false);
  });
});
