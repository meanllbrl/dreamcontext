/**
 * The new memory in the app, its readers and the two record doors (plan hafiza-v2-arayuz C1, C2, C3,
 * C7, D6; criteria 2-6). Fictional vault Orchard: Ayla (owner, this Mac's person) and Kerem.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';
import { runMemoryWrite, type MemoryDoorCtx } from '../../src/cli/commands/memory.js';
import { loadFold, resetRecordsMemo, retireRecord, writeRecord, RECORDS_REL, RecordsStoreError } from '../../src/lib/records-store.js';
import { buildCore, CORE_BUDGET_TOKENS } from '../../src/lib/core-builder.js';
import { measureSnapshot, measureSubagentBriefing } from '../../src/cli/commands/snapshot.js';
import { recordDetail, recordsView, rulesView, startView } from '../../src/lib/memory-view.js';
import {
  ensureMeFile, memberStoreRef, newEventId, newRuleId, personStoreRef, projectStoreRef, writeStore, type RuleRecord,
} from '../../src/lib/rules-store.js';

let tmp: string;
let home: string;
let root: string;
let realHome: string | undefined;

beforeEach(() => {
  resetRecordsMemo();
  tmp = mkdtempSync(join(tmpdir(), 'dc-memory-view-'));
  home = join(tmp, 'home');
  root = join(tmp, 'orchard', '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  mkdirSync(join(root, 'people'), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(root, 'core', '0.soul.md'), '---\nname: orchard\n---\n\n## Project Identity\n\nOrchard grows apples.\n');
  writeFileSync(join(root, 'people', 'people.json'), JSON.stringify({
    version: 1,
    people: {
      'ayla-test': { name: 'Ayla Test', emails: ['ayla@orchard.test'], role: 'owner' },
      'kerem-test': { name: 'Kerem Test', emails: ['kerem@orchard.test'] },
    },
  }));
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

const OWNER: NodeJS.ProcessEnv = {};
let n = 0;
function ctx(over: Partial<MemoryDoorCtx> = {}): MemoryDoorCtx {
  n += 1;
  return { root, home, env: OWNER, gate: 'ayla-test', turn: null, now: new Date(Date.UTC(2026, 11, 15, 10, n)), ...over };
}

describe('C1: what the agent reads is the measurer\'s own', () => {
  it('session: the same section ids, order and tokens as measureSnapshot, and the core lines are buildCore\'s', () => {
    runMemoryWrite('The orchard ships apples on Mondays', { kind: 'fact' }, ctx());
    runMemoryWrite('Pears are out of scope this year', { kind: 'decision' }, ctx());
    const v = startView(root, 'session', home);
    const m = measureSnapshot(root, { fireTriggers: false });
    const want = (m.budget.sections ?? []).filter((s) => s.tokens > 0);
    expect(v.sections.map((s) => s.id)).toEqual(want.map((s) => s.id));
    expect(v.sections.map((s) => s.tokens)).toEqual(want.map((s) => s.tokens));
    expect(v.sections.map((s) => s.id)).toContain('core');
    const core = buildCore(loadFold(root).fold, CORE_BUDGET_TOKENS, 'interactive', 'ayla-test', { ownerSlug: 'ayla-test', rosterless: false });
    expect(v.core!.lines).toEqual(core.lines);
    expect(v.core!.lines.map((l) => l.text)).toEqual(expect.arrayContaining(['The orchard ships apples on Mondays']));
    expect(v.core!.didNotFit).toBe(0);
    expect(v.total).toBeGreaterThan(0);
    expect(v.sections.find((s) => s.id === 'person')?.title).toBe('You · Ayla Test');
  });

  it('sub-agent: the lean briefing, with no core', () => {
    runMemoryWrite('The orchard ships apples on Mondays', { kind: 'fact' }, ctx());
    const v = startView(root, 'subagent', home);
    const m = measureSubagentBriefing({ root, form: 'lean' });
    expect(v.sections.map((s) => s.id)).toEqual((m.sections ?? []).filter((s) => s.tokens > 0).map((s) => s.id));
    expect(v.core).toBeUndefined();
    expect(v.sections.some((s) => s.id === 'core')).toBe(false);
  });

  it('counts the live records the core had no room for', () => {
    for (let i = 0; i < 40; i++) {
      writeRecord(root, { text: `Orchard row ${i} holds tree variety number ${i} with a long description of its soil, water and sun needs for the season`, kind: 'fact', by: 'agent', id: `r-row${i}` }, { home });
    }
    const v = startView(root, 'session', home);
    expect(v.core!.didNotFit).toBeGreaterThan(0);
    expect(v.core!.lines.length + v.core!.didNotFit).toBe(40);
    expect(v.core!.tokens).toBeLessThanOrEqual(CORE_BUDGET_TOKENS);
  });
});

describe('C3: the write door takes who the record is for', () => {
  it('--scope me is this Mac\'s person, project is everyone, absent is placement', () => {
    const me = runMemoryWrite('I review screens on the phone first', { kind: 'fact', scope: 'me' }, ctx());
    expect(me.code).toBe(0);
    expect(me.json.scope).toBe('person:ayla-test');
    const pr = runMemoryWrite('The release goes out from main', { kind: 'fact', scope: 'project' }, ctx());
    expect(pr.json.scope).toBe('project');
  });

  it('--scope me with a closed gate, a bad scope, or a scoped check is refused and writes nothing', () => {
    expect(runMemoryWrite('x is y', { kind: 'fact', scope: 'me' }, ctx({ gate: null })).line).toMatch(/^REFUSED: --scope me needs this Mac's person/);
    expect(runMemoryWrite('x is y', { kind: 'fact', scope: 'team' }, ctx()).line).toBe('REFUSED: --scope takes project or me');
    expect(runMemoryWrite('check x', { kind: 'check', scope: 'me' }, ctx()).line).toMatch(/^REFUSED: a check is the project's/);
    expect(() => readFileSync(join(root, RECORDS_REL), 'utf-8')).toThrow();
  });
});

describe('C2: records, scoped to the person who may see them', () => {
  it('a record of another person never appears for this gate, in the list or the detail', () => {
    writeRecord(root, { text: 'Kerem works from Izmir', kind: 'fact', by: 'person:kerem-test', scope: 'person:kerem-test', id: 'r-kerem1' }, { home });
    writeRecord(root, { text: 'Ayla reviews on the phone', kind: 'fact', by: 'person:ayla-test', scope: 'person:ayla-test', id: 'r-ayla1' }, { home });
    writeRecord(root, { text: 'Apples ship Mondays', kind: 'fact', by: 'agent', id: 'r-proj1' }, { home });
    const ayla = recordsView(root, { home, gate: 'ayla-test' });
    expect(ayla.rows.map((r) => r.id).sort()).toEqual(['r-ayla1', 'r-proj1']);
    expect(ayla.rows.find((r) => r.id === 'r-ayla1')!.scope).toBe('me');
    expect(recordDetail(root, 'r-kerem1', { home, gate: 'ayla-test' })).toBeNull();
    const kerem = recordsView(root, { home, gate: 'kerem-test' });
    expect(kerem.rows.map((r) => r.id).sort()).toEqual(['r-kerem1', 'r-proj1']);
    expect(JSON.stringify(recordsView(root, { home, gate: null }))).not.toMatch(/Izmir|phone/);
  });

  it('a change supersedes with its reason and the drawer history shows the whole chain, a replaced note included', () => {
    const a = runMemoryWrite('App addresses: 10 live per Mac', { kind: 'value', scope: 'project' }, ctx());
    const b = runMemoryWrite('App addresses: 25 live per Mac', { kind: 'value', scope: 'project', supersedes: String(a.json.id), because: 'the 10 cap blocked shared Apps' }, ctx());
    expect(b.json.action).toBe('supersede');
    const d = recordDetail(root, String(a.json.id), { home, gate: 'ayla-test' })!;
    expect(d.status).toBe('replaced');
    expect(d.history.map((h) => h.text)).toEqual(['App addresses: 25 live per Mac', 'App addresses: 10 live per Mac']);
    expect(d.history[0]!.because).toBe('the 10 cap blocked shared Apps');
    expect(d.history[1]!.self).toBe(true);
    const head = recordDetail(root, String(b.json.id), { home, gate: 'ayla-test' })!;
    expect(head.status).toBe('current');
    expect(head.writtenBy.by).toBe('person:ayla-test');
    expect(head.writtenBy.name).toBe('Ayla Test');
    // A memory-note bullet the first value replaced comes last.
    writeRecord(root, { text: 'One tunnel per App', kind: 'value', by: 'sleep', id: 'r-tun', supersedes: 'b-0123456789', targetText: 'one tunnel per App', because: 'moved to a record' }, { home });
    expect(recordDetail(root, 'r-tun', { home, gate: 'ayla-test' })!.history.map((h) => h.kind)).toEqual(['record', 'bullet']);
  });

  it('marks what the core of a new session carries, and reach for each kind', () => {
    writeRecord(root, { text: 'Apples ship Mondays', kind: 'fact', by: 'agent', id: 'r-core1' }, { home });
    writeRecord(root, { text: 'Deploys go through the beta branch', kind: 'fact', by: 'agent', id: 'r-path1', paths: ['engineering/release'] }, { home });
    writeRecord(root, { text: 'Is the beta channel green?', kind: 'check', by: 'agent', id: 'r-chk1', every: '7d' }, { home });
    const rows = recordsView(root, { home, gate: 'ayla-test' }).rows;
    const by = (id: string) => rows.find((r) => r.id === id)!;
    expect(by('r-core1')).toMatchObject({ reach: 'core', inCore: true });
    expect(by('r-path1')).toMatchObject({ reach: 'path', paths: ['engineering/release'] });
    expect(by('r-chk1').reach).toBe('sleep');
  });
});

describe('D6: retire', () => {
  it('leaves the record in the file, shows it as replaced with its reason, and the next core drops it', () => {
    writeRecord(root, { text: 'Pears ship on Fridays', kind: 'fact', by: 'agent', id: 'r-pear' }, { home });
    expect(startView(root, 'session', home).core!.lines.map((l) => l.id)).toContain('r-pear');
    const out = retireRecord(root, 'r-pear', { by: 'person:ayla-test', because: 'we stopped selling pears' }, { home });
    expect(out.line).toBe('retired r-pear');
    expect(readFileSync(join(root, RECORDS_REL), 'utf-8')).toMatch(/Pears ship on Fridays/);
    const row = recordsView(root, { home, gate: 'ayla-test' }).rows.find((r) => r.id === 'r-pear')!;
    expect(row).toMatchObject({ status: 'replaced', retired: 'we stopped selling pears' });
    expect(startView(root, 'session', home).core?.lines.map((l) => l.id) ?? []).not.toContain('r-pear');
    expect(() => retireRecord(root, 'r-pear', { by: 'x', because: 'again' }, { home })).toThrow(RecordsStoreError);
    expect(() => retireRecord(root, 'r-none', { by: 'x', because: 'y' }, { home })).toThrow(/no record/);
  });

  it('needs a reason and never retires an alert', () => {
    writeRecord(root, { text: 'Which keyboard rule stays?', kind: 'alert', by: 'sleep', id: 'r-alert1', alert: { for: 'agents' } }, { home });
    writeRecord(root, { text: 'Apples ship Mondays', kind: 'fact', by: 'agent', id: 'r-a' }, { home });
    expect(() => retireRecord(root, 'r-a', { by: 'x', because: '  ' }, { home })).toThrow(/says why/);
    expect(() => retireRecord(root, 'r-alert1', { by: 'x', because: 'y' }, { home })).toThrow(/is an alert/);
  });
});

function rule(text: string, status: 'active' | 'proposed', scope: RuleRecord['scope'], extra: Partial<RuleRecord> = {}): RuleRecord {
  return {
    id: newRuleId(), scope, ...extra, created: { at: '2026-12-02T09:00:00.000Z', by: 'owner', person: '' },
    events: [{ eid: newEventId(), at: '2026-12-02T09:00:00.000Z', op: 'create', by: 'owner', conversation: 'c1', status, headline: text, text, quotes: [{ text, turn: 't1', via: 'composer', occasion: 'o1' }] }],
  };
}

describe('C7: rules by layer', () => {
  it('lists project, person, person-global, member and proposed rules; undone ones are not listed', () => {
    const undone = rule('Old rule', 'active', 'project');
    undone.events.push({ eid: newEventId(), at: '2026-12-03T09:00:00.000Z', op: 'undo', by: 'owner', conversation: 'c1', status: 'undone' });
    writeStore(projectStoreRef(root, home), { version: 1, rules: [rule('Release from main only', 'active', 'project'), rule('Short reports', 'proposed', 'project'), undone] });
    writeStore(personStoreRef(root, 'ayla-test', home), { version: 1, rules: [rule('Screens as pictures', 'active', 'person', { person: 'ayla-test' })] });
    mkdirSync(join(root, 'agents'), { recursive: true });
    writeStore(memberStoreRef({ slug: 'doc', scope: 'project' }, root, home), { version: 1, rules: [rule('Doc measures twice', 'active', 'member', { member: 'doc' })] });
    const v = rulesView(root, { home });
    expect(v.groups.map((g) => g.layer)).toEqual(['person', 'project', 'member']);
    expect(v.groups.find((g) => g.layer === 'member')!.member).toBe('doc');
    const project = v.groups.find((g) => g.layer === 'project')!.rows;
    expect(project.map((r) => r.text)).toEqual(['Short reports', 'Release from main only']);
    expect(project[0]!.status).toBe('proposed');
    expect(v.counts).toMatchObject({ all: 4, proposed: 1, person: 1, project: 2, member: 1 });
    expect(JSON.stringify(v)).not.toMatch(/Old rule/);
  });
});
