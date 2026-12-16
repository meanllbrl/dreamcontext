/**
 * A migration's writes yield (plan hafiza-uyum-goc D8, C4): in the rule fold and the sidecar, a value a
 * person or sleep set is never replaced by a `migrate-` write, whatever the merge order, and an
 * `undo-migrate-<r>` resets only what run <r> set. Fictional ids.
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeMemoryTags, readMemoryTagsRaw, tagReplaces, writeMemoryTag, type MemoryTag } from '../../src/lib/memory-tags.js';
import { deriveRule, type RuleEvent, type RuleRecord } from '../../src/lib/rules-store.js';

function rec(events: Array<Partial<RuleEvent>>): RuleRecord {
  const create = { eid: 'e0', at: '2026-01-01T00:00:00.000Z', op: 'create', by: 'owner', conversation: '', status: 'active', headline: 'Use token colors', text: 'Use token colors' };
  return {
    id: 'cccccccccc', scope: 'project', created: { at: create.at, by: 'owner', person: '' },
    events: [create, ...events.map((e, i) => ({ eid: `e${i + 1}`, by: 'agent', conversation: '', op: 'edit', ...e }))],
  } as unknown as RuleRecord;
}

const at = (d: number): string => `2026-01-${String(d).padStart(2, '0')}T00:00:00.000Z`;

describe('rule fold: a migration yields', () => {
  it('a sleep tag wins over a migration tag, in either order of time', () => {
    const sleepFirst = rec([{ at: at(2), paths: ['design/ui'], run: 'sleep-1' }, { at: at(3), paths: ['engineering/code'], run: 'migrate-1' }]);
    const migrateFirst = rec([{ at: at(2), paths: ['engineering/code'], run: 'migrate-1' }, { at: at(3), paths: ['design/ui'], run: 'sleep-1' }]);
    expect(deriveRule(sleepFirst).paths).toEqual(['design/ui']);
    expect(deriveRule(migrateFirst).paths).toEqual(['design/ui']);
  });

  it('an agent edit with no run and a person\'s deliberate empty list count as set', () => {
    expect(deriveRule(rec([{ at: at(2), paths: ['design/ui'] }, { at: at(3), paths: ['engineering/code'], run: 'migrate-1' }])).paths).toEqual(['design/ui']);
    expect(deriveRule(rec([{ at: at(2), paths: [], run: 'manual-1' }, { at: at(3), paths: ['engineering/code'], run: 'migrate-1' }])).paths).toEqual([]);
    expect(deriveRule(rec([{ at: at(2), audience: ['super'], run: 'sleep-1' }, { at: at(3), audience: ['child'], run: 'migrate-1' }] as never)).audience).toEqual(['super']);
  });

  it('undo-migrate-<r> resets only what run <r> set', () => {
    const own = rec([{ at: at(2), paths: ['engineering/code'], run: 'migrate-1' }, { at: at(4), paths: [], run: 'undo-migrate-1' }]);
    expect(deriveRule(own).paths).toEqual([]);
    const sleptAfter = rec([{ at: at(2), paths: ['engineering/code'], run: 'migrate-1' }, { at: at(3), paths: ['design/ui'], run: 'sleep-1' }, { at: at(4), paths: [], run: 'undo-migrate-1' }]);
    expect(deriveRule(sleptAfter).paths).toEqual(['design/ui']);
    const otherRun = rec([{ at: at(2), paths: ['engineering/code'], run: 'migrate-2' }, { at: at(4), paths: [], run: 'undo-migrate-1' }]);
    expect(deriveRule(otherRun).paths).toEqual(['engineering/code']);
  });

  it('with no migration events the fold is unchanged (newest write wins)', () => {
    expect(deriveRule(rec([{ at: at(2), paths: ['design/ui'], run: 'sleep-1' }, { at: at(3), paths: ['engineering/code'] }])).paths).toEqual(['engineering/code']);
  });
});

const tag = (run: string, d: number, extra: Partial<MemoryTag> = {}): MemoryTag => ({ file: 'core/0.soul.md', paths: ['design/ui'], at: at(d), run, ...extra });
const side = (t: MemoryTag): string => JSON.stringify({ version: 1, entries: { 'b-x': t } });
const merged = (...s: string[]): MemoryTag => (JSON.parse(mergeMemoryTags(s)!) as { entries: Record<string, MemoryTag> }).entries['b-x']!;

describe('sidecar: a migration yields', () => {
  it('a migration entry never replaces a sleep or person entry, in both merge orders', () => {
    const mig = tag('migrate-1', 9, { paths: ['engineering/code'] });
    const slept = tag('sleep-1', 2);
    expect(merged(side(mig), side(slept)).run).toBe('sleep-1');
    expect(merged(side(slept), side(mig)).run).toBe('sleep-1');
    const removed = tag('manual-1', 2, { removed: true, paths: undefined });
    expect(merged(side(mig), side(removed)).removed).toBe(true);
  });

  it('an undo tombstone replaces only its own run\'s entry', () => {
    const mig = tag('migrate-1', 2);
    const undo = tag('undo-migrate-1', 5, { removed: true, paths: undefined });
    expect(merged(side(mig), side(undo)).run).toBe('undo-migrate-1');
    expect(merged(side(undo), side(mig)).run).toBe('undo-migrate-1');
    const person = tag('manual-1', 1, { paths: ['writing/docs'] });
    expect(merged(side(undo), side(person)).run).toBe('manual-1');
    expect(merged(side(person), side(undo)).run).toBe('manual-1');
    expect(tagReplaces(undo, tag('migrate-2', 1))).toBe(false);
    // Another run's older guess against this undo: the same answer in both merge orders (review r1).
    const other = tag('migrate-2', 1);
    expect(merged(side(undo), side(other)).run).toBe('migrate-2');
    expect(merged(side(other), side(undo)).run).toBe('migrate-2');
  });

  it('two ordinary entries: the newest at wins, as before', () => {
    expect(merged(side(tag('sleep-1', 2)), side(tag('sleep-2', 3))).run).toBe('sleep-2');
    expect(merged(side(tag('sleep-2', 3)), side(tag('sleep-1', 2))).run).toBe('sleep-2');
  });

  it('the local write refuses a migration tag over a person\'s, and keeps the person\'s', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yield-'));
    try {
      const root = join(dir, '_dream_context');
      writeMemoryTag(root, 'b-x', tag('sleep-1', 2), { home: dir });
      expect(() => writeMemoryTag(root, 'b-x', tag('migrate-1', 9, { paths: ['engineering/code'] }), { home: dir })).toThrow(/does not replace/);
      expect(readMemoryTagsRaw(root).entries['b-x']!.run).toBe('sleep-1');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
