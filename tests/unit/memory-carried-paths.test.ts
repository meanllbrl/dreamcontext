/**
 * A record that takes a bullet's or a record's place keeps its topic (event paths): written with no
 * paths it carries the replaced one's; an older record with none reads them through the chain; and the
 * bullet, deleted once a record holds it, is not reported as an orphan tag by doctor.
 * Fictional vault; a fake HOME per test.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bulletId, splitBullets } from '../../src/lib/memory-record.js';
import { buildMemoryIndex, MEMORY_REL, recordsForPaths } from '../../src/lib/memory-index.js';
import { appendRecordEvent, loadFold, newEid, resetRecordsMemo, writeRecord } from '../../src/lib/records-store.js';
import { clearMemoryVersionCache, writeMemoryV2Mark } from '../../src/lib/memory-version.js';
import { writeMemoryTag } from '../../src/lib/memory-tags.js';
import { checkMemoryIndex } from '../../src/cli/commands/doctor.js';

const OWNER = 'fixture-owner';
const MEMORY = `---
name: active-decisions
type: memory
---

## Known Issues

- **The desktop app freezes its bundle at build time**: replace both copies (2026-11-29).
- **Lantern search stays keyword-only** (2026-12-17): no gain from embeddings.
`;

let tmp: string;
let home: string;
let root: string;
const prevPerson = process.env.DREAMCONTEXT_PERSON;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'carried-paths-'));
  home = join(tmp, 'home');
  mkdirSync(join(home, '.dreamcontext', 'me'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'me', 'me.json'), JSON.stringify({ emails: ['owner@example.test'] }));
  process.env.DREAMCONTEXT_PERSON = OWNER;
  clearMemoryVersionCache();
  resetRecordsMemo();
  root = join(tmp, 'lantern', '_dream_context');
  for (const d of ['core', 'knowledge', 'people', 'state']) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, 'core', '0.soul.md'), '---\nname: soul\n---\n\n## Core\n\n- Lantern is a reading app.\n');
  writeFileSync(join(root, MEMORY_REL), MEMORY);
  writeFileSync(join(root, 'core', 'RULES.json'), JSON.stringify({ version: 1, rules: [] }));
  writeFileSync(join(root, 'people', 'people.json'), JSON.stringify({ version: 1, people: { [OWNER]: { name: 'Fixture Owner', emails: ['owner@example.test'], role: 'owner' } } }));
  writeFileSync(join(root, 'state', '.config.json'), JSON.stringify({ setupVersion: '0.50.6' }));
  writeMemoryV2Mark(root, { by: OWNER, now: new Date('2026-12-19T10:00:00.000Z') });
  clearMemoryVersionCache();
});

afterEach(() => {
  if (prevPerson === undefined) delete process.env.DREAMCONTEXT_PERSON; else process.env.DREAMCONTEXT_PERSON = prevPerson;
  rmSync(tmp, { recursive: true, force: true });
});

const bullets = () => splitBullets(readFileSync(join(root, MEMORY_REL), 'utf-8')).map((b) => ({ id: bulletId(MEMORY_REL, b.heading, b.lead, b.ordinal), text: b.text }));
const tag = (id: string, paths: string[]) => writeMemoryTag(root, id, { file: MEMORY_REL, paths, run: 'sleep-fixture' }, { home });
const recordPaths = (id: string): string[] => { resetRecordsMemo(); return loadFold(root).fold.records.get(id)?.paths ?? []; };
const guideIds = (path: string): string[] => { resetRecordsMemo(); return recordsForPaths(root, [path], { gate: OWNER, home }).map((r) => r.id); };
/** Delete the bullets from the prose, as a sleep or a hand cleanup does once records hold them. */
const dropBullets = () => writeFileSync(join(root, MEMORY_REL), '---\nname: active-decisions\ntype: memory\n---\n\n## Known Issues\n');

describe('a record that replaces something keeps its topic', () => {
  it('superseding a tagged bullet with no --paths carries the bullet\'s paths into the record', () => {
    const [b] = bullets();
    tag(b!.id, ['engineering/release']);
    const out = writeRecord(root, { text: 'The desktop app freezes its bundle: replace both copies and reopen', kind: 'fact', by: 'agent', supersedes: b!.id, targetText: b!.text, because: 'reworded' }, { home });
    expect(recordPaths(out.id)).toEqual(['engineering/release']);
    dropBullets();
    expect(guideIds('engineering/release')).toContain(out.id);
  });

  it('paths the writer names win over the carried ones', () => {
    const [b] = bullets();
    tag(b!.id, ['engineering/release']);
    const out = writeRecord(root, { text: 'The desktop app freezes its bundle at build time', kind: 'fact', by: 'agent', paths: ['engineering/code'], supersedes: b!.id, targetText: b!.text, because: 'retagged' }, { home });
    expect(recordPaths(out.id)).toEqual(['engineering/code']);
  });

  it('a new value of a record carries the old value\'s paths', () => {
    const first = writeRecord(root, { text: 'Node 18 is the floor', kind: 'value', by: 'agent', paths: ['engineering/code'] }, { home });
    resetRecordsMemo();
    const next = writeRecord(root, { text: 'Node 22.16 is the floor', kind: 'value', by: 'agent', supersedes: first.id, because: 'engines moved' }, { home });
    expect(recordPaths(next.id)).toEqual(['engineering/code']);
  });

  it('an older record with no paths reads them through the chain, and survives the bullet\'s deletion', () => {
    const [b] = bullets();
    tag(b!.id, ['engineering/release']);
    // Written the way an older CLI did: no paths on the record.
    appendRecordEvent(root, { eid: newEid(), id: 'r-oldwrite01', ev: 'write', kind: 'fact', text: 'Replace both app copies after a build', key: 'fact:replace-both-app-copies', by: 'agent', at: '2026-12-19T11:00:00.000Z', scope: 'project', supersedes: b!.id, targetText: b!.text, because: 'reworded' }, { home });
    expect(recordPaths('r-oldwrite01')).toEqual([]);
    dropBullets();
    expect(guideIds('engineering/release')).toContain('r-oldwrite01');
  });

  it('a bullet folded into an existing record (supersede with a successor) lends that record its tag', () => {
    const [b] = bullets();
    tag(b!.id, ['engineering/agents']);
    const rec = writeRecord(root, { text: 'Replace both app copies after a build, then reopen', kind: 'fact', by: 'agent' }, { home });
    appendRecordEvent(root, { eid: newEid(), id: b!.id, ev: 'supersede', at: '2026-12-19T12:00:00.000Z', by: 'migration', successor: rec.id, targetText: b!.text, because: 'a record already holds this note' }, { home });
    dropBullets();
    expect(guideIds('engineering/agents')).toContain(rec.id);
  });

  it('doctor does not call a deleted bullet\'s tag an orphan when a record took its place, and still flags a real orphan', () => {
    const [b1, b2] = bullets();
    tag(b1!.id, ['engineering/release']);
    tag(b2!.id, ['engineering/code']);
    writeRecord(root, { text: 'Replace both app copies after a build', kind: 'fact', by: 'agent', supersedes: b1!.id, targetText: b1!.text, because: 'moved' }, { home });
    dropBullets();
    resetRecordsMemo();
    const hit = checkMemoryIndex(root, home).find((r) => r.code === 'doctor/memory-orphan-tags');
    expect(hit).toBeDefined();
    const orphans = (hit!.evidence as { orphans: string[] }).orphans;
    expect(orphans.some((o) => o.startsWith(b2!.id))).toBe(true);
    expect(orphans.some((o) => o.startsWith(b1!.id))).toBe(false);
    // The index lists the record; nothing of b1 is lost.
    expect(buildMemoryIndex(root, { gate: OWNER, home }).records.some((r) => r.paths.includes('engineering/release'))).toBe(true);
  });
});
