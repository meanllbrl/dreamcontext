import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as gitMock from '../../src/lib/git-sync/git.js';
import { classifyPath, mergeRulesJson, resolveConflicts } from '../../src/lib/git-sync/semantic-merge.js';
import { deriveRule, mergeRulesStores, newEventId, type RuleEvent, type RuleRecord, type RulesStoreFile } from '../../src/lib/rules-store.js';

vi.mock('../../src/lib/git-sync/git.js', () => {
  const fixtures = new Map<string, { base: string; ours: string; theirs: string }>();
  const added: string[] = [];
  return {
    __setFixture: (path: string, v: { base: string; ours: string; theirs: string }) => fixtures.set(path, v),
    __added: added,
    readOursTheirsBase: (_cwd: string, path: string) => fixtures.get(path) ?? { base: '', ours: '', theirs: '' },
    addPath: (_cwd: string, p: string) => { added.push(p); },
    unmergedStages: () => [1, 2, 3],
    takeSide: () => {},
    readGitIdentity: () => ({ name: null, email: null }),
  };
});

const setFixture = (gitMock as unknown as { __setFixture: (p: string, v: { base: string; ours: string; theirs: string }) => void }).__setFixture;
const added = (gitMock as unknown as { __added: string[] }).__added;

const T = (d: number): string => `2026-11-${String(d).padStart(2, '0')}T09:00:00.000Z`;

function ev(over: Partial<RuleEvent>): RuleEvent {
  return { eid: newEventId(), at: T(2), op: 'create', by: 'agent', conversation: 'c', ...over };
}

function rule(id: string, quoteOcc = 'o1'): RuleRecord {
  return {
    id,
    scope: 'project',
    created: { at: T(2), by: 'agent', person: '' },
    events: [ev({ status: 'active', headline: `Rule ${id}`, text: `Rule ${id} text`, quotes: [{ text: 'his words here', turn: `t-${id}`, via: 'composer', occasion: quoteOcc }] })],
  };
}

const json = (s: RulesStoreFile): string => JSON.stringify(s);
const clone = <X>(x: X): X => JSON.parse(JSON.stringify(x));

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-rules-merge-home-')); added.length = 0; });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe('rules-json merge (C2, criterion 2)', () => {
  it('classifies the store and its view, with or without the in-tree prefix', () => {
    expect(classifyPath('core/RULES.json')).toBe('rules-json');
    expect(classifyPath('_dream_context/core/RULES.json')).toBe('rules-json');
    expect(classifyPath('knowledge/patterns/learned-rules.md')).toBe('learned-rules-view');
    expect(classifyPath('_dream_context/knowledge/patterns/learned-rules.md')).toBe('learned-rules-view');
    expect(classifyPath('knowledge/patterns/other.md')).toBe('knowledge-md');
  });

  it('two divergent sides merge to the union of records and of events', () => {
    const shared = rule('aaaaaaaaaa');
    const ours: RulesStoreFile = { version: 1, rules: [clone(shared), rule('bbbbbbbbbb')] };
    const theirs: RulesStoreFile = { version: 1, rules: [clone(shared), rule('cccccccccc')] };
    ours.rules[0]!.events.push(ev({ at: T(3), op: 'edit', headline: 'Edited here' }));
    theirs.rules[0]!.events.push(ev({ at: T(4), op: 'same', quotes: [{ text: 'again', turn: 't-x', via: 'telegram', occasion: 'o2' }] }));
    const merged = mergeRulesStores([json(ours), json(theirs)])!;
    expect(merged.rules.map((r) => r.id).sort()).toEqual(['aaaaaaaaaa', 'bbbbbbbbbb', 'cccccccccc']);
    const a = merged.rules.find((r) => r.id === 'aaaaaaaaaa')!;
    expect(a.events).toHaveLength(3);
    const v = deriveRule(a);
    expect(v.headline).toBe('Edited here');
    expect(v.repeats).toBe(1);
  });

  it('an undo on one side and a later same on the other: undone, with the new saying', () => {
    const base = rule('dddddddddd');
    const ours = clone(base);
    const theirs = clone(base);
    ours.events.push(ev({ at: T(3), op: 'undo', by: 'owner' }));
    theirs.events.push(ev({ at: T(4), op: 'same', status: 'active', quotes: [{ text: 'said later', turn: 't-later', via: 'composer', occasion: 'o5' }] }));
    const merged = mergeRulesStores([json({ version: 1, rules: [ours] }), json({ version: 1, rules: [theirs] })])!;
    const v = deriveRule(merged.rules[0]!);
    expect(v.status).toBe('undone');
    expect(v.sayings.map((s) => s.text)).toContain('said later');
  });

  it('repeats after a merge equal the distinct occasions in the unioned sayings', () => {
    const base = rule('eeeeeeeeee', 'o1');
    const ours = clone(base);
    const theirs = clone(base);
    ours.events.push(ev({ at: T(3), op: 'same', quotes: [{ text: 'a', turn: 't2', via: 'composer', occasion: 'o2' }] }));
    theirs.events.push(ev({ at: T(4), op: 'same', quotes: [{ text: 'b', turn: 't3', via: 'composer', occasion: 'o2' }] }));
    theirs.events.push(ev({ at: T(5), op: 'same', quotes: [{ text: 'c', turn: 't4', via: 'telegram', occasion: 'o3' }] }));
    const merged = mergeRulesStores([json({ version: 1, rules: [ours] }), json({ version: 1, rules: [theirs] })])!;
    expect(deriveRule(merged.rules[0]!).repeats).toBe(2);
  });

  it('a side that does not parse is never merged as empty', () => {
    expect(mergeRulesStores(['{"rules": [', json({ version: 1, rules: [] })])).toBeNull();
    expect(mergeRulesJson('', '<<<<<<< ours', json({ version: 1, rules: [] })).merged).toBeNull();
  });

  it('resolveConflicts writes the merged store, regenerates the view from it and stages both', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dc-rules-merge-'));
    mkdirSync(join(cwd, '_dream_context', 'core'), { recursive: true });
    mkdirSync(join(cwd, '_dream_context', 'knowledge', 'patterns'), { recursive: true });
    const ours = json({ version: 1, rules: [rule('ffffffffff')] });
    const theirs = json({ version: 1, rules: [rule('gggggggggg')] });
    writeFileSync(join(cwd, '_dream_context', 'core', 'RULES.json'), `<<<<<<< ours\n${ours}\n=======\n${theirs}\n>>>>>>> theirs\n`);
    writeFileSync(join(cwd, '_dream_context', 'knowledge', 'patterns', 'learned-rules.md'), '<<<<<<< ours\nx\n=======\ny\n>>>>>>> theirs\n');
    setFixture('_dream_context/core/RULES.json', { base: '', ours, theirs });
    setFixture('_dream_context/knowledge/patterns/learned-rules.md', { base: '', ours: 'x', theirs: 'y' });
    const r = resolveConflicts(cwd, ['_dream_context/knowledge/patterns/learned-rules.md', '_dream_context/core/RULES.json'], { home });
    expect(r.resolved.sort()).toEqual(['_dream_context/core/RULES.json', '_dream_context/knowledge/patterns/learned-rules.md']);
    expect(r.deferredToAgent).toEqual([]);
    const store = JSON.parse(readFileSync(join(cwd, '_dream_context', 'core', 'RULES.json'), 'utf-8')) as RulesStoreFile;
    expect(store.rules.map((x) => x.id).sort()).toEqual(['ffffffffff', 'gggggggggg']);
    // The view is regenerated at core/RULES.md (plan kural-yeri decision 3); the conflicted legacy view is removed and its removal staged.
    const view = readFileSync(join(cwd, '_dream_context', 'core', 'RULES.md'), 'utf-8');
    expect(view).toContain('generated: true');
    expect(view).toContain('Rule ffffffffff');
    expect(view).toContain('Rule gggggggggg');
    expect(view).not.toContain('<<<<<<<');
    expect(existsSync(join(cwd, '_dream_context', 'knowledge', 'patterns', 'learned-rules.md'))).toBe(false);
    expect(added).toContain('_dream_context/core/RULES.md');
    expect(added).toContain('_dream_context/knowledge/patterns/learned-rules.md');
    rmSync(cwd, { recursive: true, force: true });
  });

  it('an unparsable side goes to the human, never merged as empty', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dc-rules-merge-bad-'));
    mkdirSync(join(cwd, 'core'), { recursive: true });
    setFixture('core/RULES.json', { base: '', ours: '{"rules": [', theirs: json({ version: 1, rules: [] }) });
    const r = resolveConflicts(cwd, ['core/RULES.json'], { home });
    expect(r.deferredToHuman).toEqual([{ path: 'core/RULES.json', class: 'rules-json' }]);
    rmSync(cwd, { recursive: true, force: true });
  });
});

describe('member rules merge (AC8: a shared project member merges by union)', () => {
  const mrule = (id: string): RuleRecord => ({ ...rule(id), scope: 'member', member: 'scout' });

  it('classifies agents/<slug>.rules.json, with or without the in-tree prefix; the view is not a store', () => {
    expect(classifyPath('agents/scout.rules.json')).toBe('member-rules-json');
    expect(classifyPath('_dream_context/agents/scout.rules.json')).toBe('member-rules-json');
    expect(classifyPath('agents/../core/x.rules.json')).not.toBe('member-rules-json');
  });

  it('resolveConflicts writes the union of both sides into the member store and stages it', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dc-member-merge-'));
    mkdirSync(join(cwd, '_dream_context', 'agents'), { recursive: true });
    const rel = '_dream_context/agents/scout.rules.json';
    const ours = json({ version: 1, rules: [mrule('hhhhhhhhhh')] });
    const theirs = json({ version: 1, rules: [mrule('iiiiiiiiii')] });
    writeFileSync(join(cwd, rel), `<<<<<<< ours\n${ours}\n=======\n${theirs}\n>>>>>>> theirs\n`);
    setFixture(rel, { base: '', ours, theirs });
    const r = resolveConflicts(cwd, [rel], { home });
    expect(r.resolved).toEqual([rel]);
    expect(r.deferredToHuman).toEqual([]);
    const store = JSON.parse(readFileSync(join(cwd, rel), 'utf-8')) as RulesStoreFile;
    expect(store.rules.map((x) => x.id).sort()).toEqual(['hhhhhhhhhh', 'iiiiiiiiii']);
    expect(added).toContain(rel);
    rmSync(cwd, { recursive: true, force: true });
  });
});

describe('person stores and the memory-tags sidecar (plan kural-yeri AC12)', () => {
  function personRule(id: string, slug: string): RuleRecord {
    return { ...rule(id), scope: 'person', person: slug, events: [ev({ status: 'active', headline: `Rule ${id}`, text: `Rule ${id} text`, paths: ['communication/owner'], quotes: [{ text: 'my words', turn: `t-${id}`, via: 'composer', occasion: 'o1' }] })] };
  }

  it('classifies person stores, their views, the sidecar and the new project view', () => {
    expect(classifyPath('people/ayla-test/rules.json')).toBe('person-rules-json');
    expect(classifyPath('_dream_context/people/ayla-test/rules.json')).toBe('person-rules-json');
    expect(classifyPath('people/ayla-test/rules.md')).toBe('person-rules-view');
    expect(classifyPath('people/Bad_Slug/rules.json')).not.toBe('person-rules-json');
    expect(classifyPath('core/memory-tags.json')).toBe('memory-tags-json');
    expect(classifyPath('core/RULES.md')).toBe('learned-rules-view');
  });

  it('both sides editing a person store merge by event (any slug, even off the roster) and the view regenerates', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dc-person-merge-'));
    mkdirSync(join(cwd, '_dream_context', 'people', 'ayla-test'), { recursive: true });
    const base = personRule('aaaaaaaaaa', 'ayla-test');
    const ours = clone(base);
    ours.events.push(ev({ at: T(3), op: 'edit', paths: ['communication/owner', 'presentation/report'] }));
    const theirs = clone(base);
    theirs.events.push(ev({ at: T(4), op: 'same', quotes: [{ text: 'again', turn: 't-2', via: 'composer', occasion: 'o2' }] }));
    const rel = '_dream_context/people/ayla-test/rules.json';
    writeFileSync(join(cwd, rel), '<<<<<<< ours\nx\n=======\ny\n>>>>>>> theirs\n');
    setFixture(rel, { base: json({ version: 1, rules: [base] }), ours: json({ version: 1, rules: [ours] }), theirs: json({ version: 1, rules: [theirs] }) });
    const r = resolveConflicts(cwd, [rel], { home });
    expect(r.resolved).toContain(rel);
    const store = JSON.parse(readFileSync(join(cwd, rel), 'utf-8')) as RulesStoreFile;
    expect(store.rules).toHaveLength(1);
    expect(store.rules[0]!.events).toHaveLength(3);
    const v = deriveRule(store.rules[0]!, new Date(T(5)));
    expect(v.paths).toEqual(['communication/owner', 'presentation/report']);
    expect(v.repeats).toBe(1);
    const view = readFileSync(join(cwd, '_dream_context', 'people', 'ayla-test', 'rules.md'), 'utf-8');
    expect(view).toContain('generated: true');
    expect(view).toContain('Rule aaaaaaaaaa');
    expect(added).toContain('_dream_context/people/ayla-test/rules.md');
    rmSync(cwd, { recursive: true, force: true });
  });

  it('both sides editing the sidecar merge per id, the newest write winning (tombstones included)', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dc-tags-merge-'));
    mkdirSync(join(cwd, '_dream_context', 'core'), { recursive: true });
    const rel = '_dream_context/core/memory-tags.json';
    const side = (entries: Record<string, unknown>): string => JSON.stringify({ version: 1, entries });
    const ours = side({
      'b-one': { file: 'core/0.soul.md', paths: ['design/ui'], at: T(3) },
      'b-two': { file: 'core/2.memory.md', paths: ['engineering/code'], at: T(3) },
    });
    const theirs = side({
      'b-one': { file: 'core/0.soul.md', removed: true, at: T(4) },
      'b-two': { file: 'core/2.memory.md', paths: ['engineering/test'], at: T(2) },
      'b-three': { file: 'people/kerem-test.md', paths: ['communication/team'], at: T(2) },
    });
    writeFileSync(join(cwd, rel), '<<<<<<< ours\nx\n=======\ny\n>>>>>>> theirs\n');
    setFixture(rel, { base: '', ours, theirs });
    const r = resolveConflicts(cwd, [rel], { home });
    expect(r.resolved).toContain(rel);
    const merged = JSON.parse(readFileSync(join(cwd, rel), 'utf-8')) as { entries: Record<string, { removed?: boolean; paths?: string[] }> };
    expect(merged.entries['b-one']!.removed).toBe(true);
    expect(merged.entries['b-two']!.paths).toEqual(['engineering/code']);
    expect(merged.entries['b-three']!.paths).toEqual(['communication/team']);
    rmSync(cwd, { recursive: true, force: true });
  });
});
