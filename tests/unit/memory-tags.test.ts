import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MEMORY_TAGS_REL, indexedHere, mergeMemoryTags, readMemoryTags, readMemoryTagsRaw, writeMemoryTag,
} from '../../src/lib/memory-tags.js';

/** The memory-tags sidecar (plan kural-yeri C3). Fictional files and people only. */

let tmp: string;
let home: string;
let root: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-memory-tags-'));
  home = join(tmp, 'home');
  root = join(tmp, 'orchard', '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  mkdirSync(home, { recursive: true });
});
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

const at = (d: number): string => `2026-12-${String(d).padStart(2, '0')}T09:00:00.000Z`;

describe('writeMemoryTag / readMemoryTags', () => {
  it('writes one entry under the lock, returns the previous one, and reads it back', () => {
    expect(writeMemoryTag(root, 'b-soul-1', { file: 'core/0.soul.md', paths: ['design/ui'], run: 'r1' }, { now: new Date(at(1)), home })).toBeNull();
    const prev = writeMemoryTag(root, 'b-soul-1', { file: 'core/0.soul.md', paths: ['design/ux'], severity: 'high' }, { now: new Date(at(2)), home });
    expect(prev).toMatchObject({ file: 'core/0.soul.md', paths: ['design/ui'], run: 'r1', at: at(1) });
    const tags = readMemoryTags(root, null);
    expect(tags.get('b-soul-1')).toMatchObject({ paths: ['design/ux'], severity: 'high', at: at(2) });
  });

  it('a tombstone is kept on disk but not returned', () => {
    writeMemoryTag(root, 'b-x', { file: 'core/2.memory.md', paths: ['engineering/code'] }, { now: new Date(at(1)), home });
    writeMemoryTag(root, 'b-x', { file: 'core/2.memory.md', removed: true }, { now: new Date(at(2)), home });
    expect(readMemoryTags(root, null).has('b-x')).toBe(false);
    expect(readMemoryTagsRaw(root).entries['b-x']?.removed).toBe(true);
  });

  it('returns another person\'s person-file entries never; the gate\'s own only', () => {
    writeMemoryTag(root, 'b-ayla', { file: 'people/ayla-test.md', paths: ['communication/owner'] }, { home });
    writeMemoryTag(root, 'b-kerem', { file: 'people/kerem-test.md', paths: ['communication/team'] }, { home });
    expect([...readMemoryTags(root, 'kerem-test').keys()]).toEqual(['b-kerem']);
    expect([...readMemoryTags(root, null).keys()]).toEqual([]);
    expect(Object.keys(readMemoryTagsRaw(root).entries).sort()).toEqual(['b-ayla', 'b-kerem']);
    expect(indexedHere('knowledge/patterns/design.md', null)).toBe(true);
    expect(indexedHere('people/ayla-test/rules.json', 'ayla-test')).toBe(false);
  });

  it('skips and lists a malformed entry, and writes it back untouched', () => {
    writeFileSync(join(root, MEMORY_TAGS_REL), JSON.stringify({ version: 1, entries: { bad: { file: '../etc/passwd', at: at(1) }, odd: 7 } }));
    const raw = readMemoryTagsRaw(root);
    expect(raw.invalid.sort()).toEqual(['bad', 'odd']);
    writeMemoryTag(root, 'b-ok', { file: 'core/0.soul.md', paths: ['writing/copy'] }, { home });
    const onDisk = JSON.parse(readFileSync(join(root, MEMORY_TAGS_REL), 'utf-8')) as { entries: Record<string, unknown> };
    expect(onDisk.entries.odd).toBe(7);
    expect(onDisk.entries.bad).toEqual({ file: '../etc/passwd', at: at(1) });
  });

  it('refuses a symlinked sidecar or core dir', () => {
    const outside = mkdtempSync(join(tmpdir(), 'dc-memory-tags-out-'));
    writeFileSync(join(outside, 'memory-tags.json'), JSON.stringify({ version: 1, entries: {} }));
    symlinkSync(join(outside, 'memory-tags.json'), join(root, MEMORY_TAGS_REL));
    expect(() => writeMemoryTag(root, 'b-1', { file: 'core/0.soul.md' }, { home })).toThrow(/symlink/);
    expect(readMemoryTags(root, null).size).toBe(0);
    rmSync(outside, { recursive: true, force: true });
  });

  it('refuses an entry that fails the schema', () => {
    expect(() => writeMemoryTag(root, 'b-1', { file: '/abs/path.md' }, { home })).toThrow();
    expect(() => writeMemoryTag(root, 'b 1', { file: 'core/0.soul.md' }, { home })).toThrow();
  });
});

describe('mergeMemoryTags', () => {
  const side = (entries: Record<string, unknown>): string => JSON.stringify({ version: 1, entries });

  it('per id the newest write wins; a tombstone wins when newer; an id on one side is kept', () => {
    const merged = JSON.parse(mergeMemoryTags([
      side({ a: { file: 'core/0.soul.md', paths: ['design/ui'], at: at(2) }, b: { file: 'core/0.soul.md', paths: ['design/ux'], at: at(5) } }),
      side({ a: { file: 'core/0.soul.md', removed: true, at: at(3) }, c: { file: 'people/ayla-test.md', paths: ['communication/owner'], at: at(1) } }),
    ])!) as { entries: Record<string, { removed?: boolean; paths?: string[] }> };
    expect(merged.entries.a!.removed).toBe(true);
    expect(merged.entries.b!.paths).toEqual(['design/ux']);
    expect(merged.entries.c!.paths).toEqual(['communication/owner']);
  });

  it('a side that does not parse adds nothing; null when none parses', () => {
    expect(mergeMemoryTags(['<<<<<<< ours', '{'])).toBeNull();
    const one = mergeMemoryTags(['<<<<<<< ours', side({ a: { file: 'core/0.soul.md', at: at(1) } })]);
    expect(JSON.parse(one!).entries.a.file).toBe('core/0.soul.md');
  });

  it('is deterministic: the same sides give the same bytes in any order', () => {
    const x = side({ z: { file: 'core/0.soul.md', at: at(1) }, a: { file: 'core/0.soul.md', at: at(2) } });
    const y = side({ m: { file: 'core/2.memory.md', at: at(1) } });
    expect(mergeMemoryTags([x, y])).toBe(mergeMemoryTags([y, x]));
  });
});
