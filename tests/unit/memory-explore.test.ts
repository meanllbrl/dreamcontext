/**
 * Core as one explorer, its index (plan core-tek-ekran C1, D2-D5; criteria 2, 3). Fictional vault
 * Orchard: Ayla (owner, this Mac's person) and Kerem.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';
import { resetRecordsMemo, writeRecord } from '../../src/lib/records-store.js';
import { resetKnowledgeIndexMemo } from '../../src/lib/knowledge-index.js';
import { exploreIndex, humanise, recordTitle, resetExploreMemo } from '../../src/lib/memory-explore.js';
import { recordsView, rulesView } from '../../src/lib/memory-view.js';
import { ensureMeFile, newEventId, newRuleId, personStoreRef, projectStoreRef, writeStore, type RuleRecord } from '../../src/lib/rules-store.js';

let tmp: string;
let home: string;
let root: string;
let realHome: string | undefined;

function rule(text: string, status: 'active' | 'proposed', scope: RuleRecord['scope'], extra: Partial<RuleRecord> = {}, paths?: string[]): RuleRecord {
  return {
    id: newRuleId(), scope, ...extra, created: { at: '2026-12-02T09:00:00.000Z', by: 'owner', person: '' },
    events: [{ eid: newEventId(), at: '2026-12-02T09:00:00.000Z', op: 'create', by: 'owner', conversation: 'c1', status, headline: text, text, ...(paths ? { paths } : {}), quotes: [{ text, turn: 't1', via: 'composer', occasion: 'o1' }] }],
  } as RuleRecord;
}

beforeEach(() => {
  resetRecordsMemo();
  resetExploreMemo();
  resetKnowledgeIndexMemo();
  tmp = mkdtempSync(join(tmpdir(), 'dc-memory-explore-'));
  home = join(tmp, 'home');
  root = join(tmp, 'orchard', '_dream_context');
  for (const d of ['core', 'people', 'knowledge/patterns', 'knowledge/features', 'knowledge/archive']) mkdirSync(join(root, d), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(root, 'core', '0.soul.md'), '---\nname: orchard\n---\n\nOrchard grows apples.\n');
  writeFileSync(join(root, 'core', '4.tech_stack.md'), '---\nname: tech\n---\n\nNode.\n');
  writeFileSync(join(root, 'core', 'RULES.md'), 'store\n');
  writeFileSync(join(root, 'core', 'taxonomy.json'), '{}');
  writeFileSync(join(root, 'people', 'people.json'), JSON.stringify({
    version: 1,
    people: {
      'ayla-test': { name: 'Ayla Test', emails: ['ayla@orchard.test'], role: 'owner' },
      'kerem-test': { name: 'Kerem Test', emails: ['kerem@orchard.test'] },
    },
  }));
  writeFileSync(join(root, 'knowledge', 'harvest-calendar.md'), '---\nname: Harvest calendar\ndescription: When each row is picked\npaths: ["design/ui"]\n---\n\n# Harvest\n\nApples in **September**.\n');
  writeFileSync(join(root, 'knowledge', 'patterns', 'crate-reuse.md'), '---\nname: crate-reuse\n---\n\nReuse the crates.\n');
  writeFileSync(join(root, 'knowledge', 'features', 'orchard-map.md'), '---\nname: Orchard map\ntype: feature\n---\n\nA map.\n');
  writeFileSync(join(root, 'knowledge', 'archive', 'old-notes.md'), '---\nname: Old notes\n---\n\nOld.\n');
  ensureMeFile(home, 'ayla@orchard.test');
  process.env.DREAMCONTEXT_PERSON = 'ayla-test';
  realHome = process.env.HOME;
  process.env.HOME = home;
  writeMemoryV2Mark(root, { by: 'test' });
});

afterEach(() => {
  delete process.env.DREAMCONTEXT_PERSON;
  if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
  rmSync(tmp, { recursive: true, force: true });
});

describe('C1: the explore index', () => {
  it('groups every reader\'s items, lists only the allowed core files and never a store file', () => {
    writeRecord(root, { text: 'Apples ship on Mondays. Trucks leave at six.', kind: 'fact', by: 'agent', id: 'r-a1' }, { home });
    writeRecord(root, { text: 'Pears are out of scope this year', kind: 'decision', by: 'agent', id: 'r-d1', paths: ['engineering/release'] }, { home });
    writeRecord(root, { text: 'Which crate size stays?', kind: 'alert', by: 'sleep', id: 'r-al1', alert: { for: 'person:ayla-test' } }, { home });
    writeStore(projectStoreRef(root, home), { version: 1, rules: [rule('Release from main only', 'active', 'project'), rule('Short reports', 'proposed', 'project')] });
    writeStore(personStoreRef(root, 'ayla-test', home), { version: 1, rules: [rule('Screens as pictures', 'active', 'person', { person: 'ayla-test' }, ['design/ui'])] });

    const ix = exploreIndex(root, { home, gate: 'ayla-test' });
    const by = (k: string) => ix.items.find((i) => i.key === k);
    expect(by('rec:r-a1')).toMatchObject({ kind: 'Fact', group: 'facts', title: 'Apples ship on Mondays', topic: 'general' });
    expect(by('rec:r-d1')).toMatchObject({ kind: 'Decision', topic: 'engineering', paths: ['engineering/release'] });
    expect(by('rec:r-al1')).toMatchObject({ kind: 'Alert', group: 'waiting', waiting: true });
    const rules = ix.items.filter((i) => i.key.startsWith('rule:'));
    expect(rules.find((r) => r.title === 'Short reports')).toMatchObject({ group: 'waiting', kind: 'Rule', waiting: true });
    expect(rules.find((r) => r.title === 'Screens as pictures')).toMatchObject({ group: 'rules', kind: 'Preference', topic: 'design' });
    expect(rules.find((r) => r.title === 'Screens as pictures')!.sub).toMatch(/^Yours, this project · /);
    expect(by('doc:harvest-calendar')).toMatchObject({ kind: 'Knowledge', group: 'generated', browse: true, title: 'Harvest calendar', topic: 'design' });
    expect(by('doc:harvest-calendar')!.text).toContain('When each row is picked');
    expect(by('doc:patterns/crate-reuse')).toMatchObject({ kind: 'Pattern', title: 'Crate reuse' });
    expect(by('doc:features/orchard-map')).toMatchObject({ kind: 'Feature' });
    expect(by('doc:archive/old-notes')).toMatchObject({ browse: false });
    expect(ix.items.filter((i) => i.group === 'project').map((i) => i.key)).toEqual(['core:0.soul.md', 'core:4.tech_stack.md', 'person:ayla-test', 'person:kerem-test']);
    expect(JSON.stringify(ix)).not.toMatch(/RULES\.md|taxonomy\.json|records\.jsonl/);

    // Criterion 3: the groups sum to the readers' counts.
    const recs = recordsView(root, { home, gate: 'ayla-test' }).rows.length;
    const ruleCount = rulesView(root, { home }).counts.all;
    expect(ix.items.filter((i) => i.key.startsWith('rec:')).length).toBe(recs);
    expect(ix.items.filter((i) => i.key.startsWith('rule:')).length).toBe(ruleCount);
    expect(ix.counts.waiting + ix.counts.rules + ix.counts.facts + ix.counts.generated + ix.counts.project).toBe(ix.items.length);
  });

  it('another person\'s record is never in the index', () => {
    writeRecord(root, { text: 'Kerem works from Izmir', kind: 'fact', by: 'person:kerem-test', scope: 'person:kerem-test', id: 'r-kerem' }, { home });
    writeRecord(root, { text: 'Ayla reviews on the phone', kind: 'fact', by: 'person:ayla-test', scope: 'person:ayla-test', id: 'r-ayla' }, { home });
    const ix = exploreIndex(root, { home, gate: 'ayla-test' });
    expect(ix.items.some((i) => i.key === 'rec:r-ayla')).toBe(true);
    expect(JSON.stringify(ix)).not.toMatch(/r-kerem|Izmir/);
    expect(JSON.stringify(exploreIndex(root, { home, gate: null }))).not.toMatch(/r-kerem|r-ayla/);
  });

  it('D13: a warm read reuses the rows, and a record or rule write shows on the next read', () => {
    writeRecord(root, { text: 'Apples ship on Mondays', kind: 'fact', by: 'agent', id: 'r-m1' }, { home });
    const first = exploreIndex(root, { home, gate: 'ayla-test' });
    expect(exploreIndex(root, { home, gate: 'ayla-test' }).items.find((i) => i.key === 'rec:r-m1')).toBe(first.items.find((i) => i.key === 'rec:r-m1'));
    writeRecord(root, { text: 'Pears ship on Fridays', kind: 'fact', by: 'agent', id: 'r-m2' }, { home });
    expect(exploreIndex(root, { home, gate: 'ayla-test' }).items.some((i) => i.key === 'rec:r-m2')).toBe(true);
    writeStore(projectStoreRef(root, home), { version: 1, rules: [rule('Release from main only', 'active', 'project')] });
    expect(exploreIndex(root, { home, gate: 'ayla-test' }).items.some((i) => i.title === 'Release from main only')).toBe(true);
    // Another gate is its own entry: Kerem never gets Ayla's rows from the memo.
    writeRecord(root, { text: 'Ayla reviews on the phone', kind: 'fact', by: 'person:ayla-test', scope: 'person:ayla-test', id: 'r-ayla2' }, { home });
    expect(exploreIndex(root, { home, gate: 'ayla-test' }).items.some((i) => i.key === 'rec:r-ayla2')).toBe(true);
    expect(exploreIndex(root, { home, gate: 'kerem-test' }).items.some((i) => i.key === 'rec:r-ayla2')).toBe(false);
  });

  it('a replaced record is found by search, not browsed', () => {
    writeRecord(root, { text: 'App addresses: 10 live per Mac', kind: 'value', by: 'agent', id: 'r-v1' }, { home });
    writeRecord(root, { text: 'App addresses: 25 live per Mac', kind: 'value', by: 'agent', id: 'r-v2', supersedes: 'r-v1', because: 'shared Apps' }, { home });
    const ix = exploreIndex(root, { home, gate: 'ayla-test' });
    expect(ix.items.find((i) => i.key === 'rec:r-v1')).toMatchObject({ browse: false, status: 'Replaced' });
    expect(ix.items.find((i) => i.key === 'rec:r-v2')).toMatchObject({ browse: true, status: 'Current' });
  });
});

describe('D4: titles', () => {
  it('a record is named by its first sentence, cut at a word under 70 characters', () => {
    expect(recordTitle('Apples ship on Mondays. Trucks leave at six.')).toBe('Apples ship on Mondays');
    const long = recordTitle('The global CLI is a real npm pack install, never a worktree symlink, for both nvm and brew installs on every Mac');
    expect(long.length).toBeLessThanOrEqual(71);
    expect(long.endsWith('…')).toBe(true);
    expect(long).not.toMatch(/\s…$/);
    expect(recordTitle('★★★ Sleep learns patterns.')).toBe('Sleep learns patterns');
    expect(humanise('patterns/build-and-propagate-pattern')).toBe('Build and propagate pattern');
  });
});
