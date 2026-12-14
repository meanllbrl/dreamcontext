/**
 * The synthetic gold list (plan kural-yeri decision 18, AC15 synthetic half): a fictional vault with
 * fictional ids and an events list (event path -> the records that must arrive on it). `recordsForPaths`
 * must return every expected record for every path (100%) and nothing else: no archived file, no
 * untagged rule, no record of another path.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMemoryIndex, recordsForPaths, resetMemoryIndexMemo } from '../../src/lib/memory-index.js';
import { writeMemoryTag } from '../../src/lib/memory-tags.js';
import { personGate } from '../../src/lib/person-gate.js';

const FIXTURE = join(__dirname, '..', 'fixtures', 'memory-gold');

let tmp: string;
let root: string;
let home: string;
let gate: string | null;
const prevPerson = process.env.DREAMCONTEXT_PERSON;

/** `rule:<id>` | `file:<rel>` | `bullet:<file>#<title>` -> the record id. */
const resolved = new Map<string, string>();

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'memory-gold-'));
  root = join(tmp, 'project', '_dream_context');
  home = join(tmp, 'home');
  mkdirSync(join(tmp, 'project'), { recursive: true });
  cpSync(join(FIXTURE, 'brain'), root, { recursive: true });
  mkdirSync(join(home, '.dreamcontext', 'me'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'me', 'me.json'), JSON.stringify({ emails: ['owner@example.test'] }));
  process.env.DREAMCONTEXT_PERSON = 'fixture-owner';
  resetMemoryIndexMemo();
  gate = personGate(root, home);

  // Bullet tags live in the sidecar; their ids are derived, so the test writes them by title.
  const { records } = buildMemoryIndex(root, { gate, home });
  const tags = JSON.parse(readFileSync(join(FIXTURE, 'tags.json'), 'utf-8')) as Array<{ file: string; title: string; paths: string[] }>;
  for (const t of tags) {
    const rec = records.find((r) => r.id.startsWith('b-') && r.source.file === t.file && r.title === t.title);
    if (!rec) throw new Error(`fixture bullet not found: ${t.file}#${t.title}`);
    writeMemoryTag(root, rec.id, { file: t.file, paths: t.paths }, { home });
    resolved.set(`bullet:${t.file}#${t.title}`, rec.id);
  }
  resetMemoryIndexMemo();
});

afterAll(() => {
  if (prevPerson === undefined) delete process.env.DREAMCONTEXT_PERSON;
  else process.env.DREAMCONTEXT_PERSON = prevPerson;
  rmSync(tmp, { recursive: true, force: true });
});

function idOf(key: string): string {
  if (key.startsWith('rule:')) return key.slice(5);
  if (key.startsWith('file:')) return key;
  const id = resolved.get(key);
  if (!id) throw new Error(`unresolved gold key ${key}`);
  return id;
}

describe('memory gold list (synthetic)', () => {
  const events = JSON.parse(readFileSync(join(FIXTURE, 'events.json'), 'utf-8')) as Record<string, string[]>;

  it('the gate opens for the fixture owner (the person layer is part of the gold list)', () => {
    expect(gate).toBe('fixture-owner');
  });

  for (const [path, keys] of Object.entries(events)) {
    it(`${path}: every expected record arrives, and nothing else`, () => {
      const got = recordsForPaths(root, [path], { gate, home }).map((r) => r.id);
      const want = keys.map(idOf);
      for (const id of want) expect(got, `${path} misses ${id}`).toContain(id);
      expect(new Set(got)).toEqual(new Set(want));
    });
  }

  it('scores 100% over the whole list', () => {
    let hit = 0;
    let total = 0;
    for (const [path, keys] of Object.entries(events)) {
      const got = new Set(recordsForPaths(root, [path], { gate, home }).map((r) => r.id));
      for (const k of keys) { total++; if (got.has(idOf(k))) hit++; }
    }
    expect(total).toBeGreaterThan(0);
    expect(hit / total).toBe(1);
  });

  it('never returns an archived file or an untagged rule', () => {
    const all = Object.keys(events).flatMap((p) => recordsForPaths(root, [p], { gate, home }).map((r) => r.id));
    expect(all).not.toContain('file:knowledge/archive/old-release.md');
    expect(all).not.toContain('cccccccccc');
    expect(all).not.toContain('file:knowledge/unrelated.md');
  });
});
