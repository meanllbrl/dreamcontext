import { describe, it, expect } from 'vitest';
import { placeRecord, type PlaceInput } from '../../src/lib/memory-place.js';
import type { MemoryRecord } from '../../src/lib/memory-record.js';

/** Placement (plan kural-yeri C11, decisions 6 and 7, AC4): one test per rule. Fictional ids and people. */

function rec(id: string, over: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id, title: id, key: id, paths: ['engineering/code'], unknownPaths: [], loadWhen: '', type: 'rule', scope: 'project',
    learnedBy: 'person:kerem-test', severity: 'high', always: false, links: [], source: { file: 'core/RULES.json', anchor: id, at: '2026-12-01T09:00:00.000Z' },
    status: 'active', text: id, eventLoaded: true, ...over,
  };
}

const base = (over: Partial<PlaceInput>): PlaceInput => ({ paths: ['engineering/code'], speaker: 'agent', text: 'a rule', at: '2026-12-10T09:00:00.000Z', ownerSlug: 'ayla-test', ...over });

describe('placeRecord: the layer (decision 6)', () => {
  it('an unsure engineering/code rule lands in project', () => {
    expect(placeRecord(base({ unsure: true }), []).scope).toBe('project');
  });

  it('an unsure communication/owner rule lands in person', () => {
    expect(placeRecord(base({ unsure: true, paths: ['communication/owner'] }), []).scope).toBe('person');
    expect(placeRecord(base({ unsure: true, paths: ['presentation/report'] }), []).scope).toBe('person');
  });

  it('mixed paths stay in project', () => {
    expect(placeRecord(base({ unsure: true, paths: ['communication/owner', 'engineering/code'] }), []).scope).toBe('project');
  });

  it('the layer asked for wins', () => {
    expect(placeRecord(base({ requestedScope: 'person-global', paths: ['engineering/code'] }), []).scope).toBe('person-global');
    expect(placeRecord(base({ requestedScope: 'project', paths: ['communication/owner'] }), []).scope).toBe('project');
  });

  it('a teammate\'s "for everyone" rule is a project rule, the owner is told and offered Kişiye taşı', () => {
    const p = placeRecord(base({ speaker: 'teammate', forEveryone: true, paths: ['communication/team'], requestedScope: 'person' }), []);
    expect(p).toMatchObject({ scope: 'project', notifyOwner: true, moveToPersonOffer: true });
    expect(placeRecord(base({ speaker: 'owner', unsure: true }), []).moveToPersonOffer).toBe(false);
  });
});

describe('placeRecord: contradictions (decisions 6, 7)', () => {
  it('his words win over a teammate\'s, whichever is newer', () => {
    const old = rec('oldteammate', { learnedBy: 'person:kerem-test', source: { file: 'core/RULES.json', at: '2026-12-11T09:00:00.000Z' } });
    const p = placeRecord(base({ speaker: 'owner', contradicts: [old.id] }), [old]);
    expect(p.supersedes).toEqual([old.id]);
    expect(p.links).toEqual([{ kind: 'supersedes', id: old.id }]);
    const his = rec('hisold', { learnedBy: 'person:ayla-test' });
    const q = placeRecord(base({ speaker: 'teammate', contradicts: [his.id] }), [his]);
    expect(q.supersedes).toEqual([]);
    expect(q.supersededBy).toBe(his.id);
    expect(q.links).toEqual([{ kind: 'contradicts', id: his.id }]);
  });

  it('both his or neither his: the newer wins', () => {
    const older = rec('older', { learnedBy: 'person:ayla-test', source: { file: 'core/RULES.json', at: '2026-12-01T09:00:00.000Z' } });
    expect(placeRecord(base({ speaker: 'owner', contradicts: ['older'] }), [older]).supersedes).toEqual(['older']);
    const newer = rec('newer', { learnedBy: 'agent', source: { file: 'core/RULES.json', at: '2026-12-20T09:00:00.000Z' } });
    const p = placeRecord(base({ speaker: 'agent', contradicts: ['newer'] }), [newer]);
    expect(p.supersedes).toEqual([]);
    expect(p.supersededBy).toBe('newer');
  });

  it('person vs project on the same communication/presentation path: the person\'s wins (his words)', () => {
    const project = rec('projrule', { scope: 'project', paths: ['communication/owner'], learnedBy: 'person:ayla-test' });
    const p = placeRecord(base({ speaker: 'owner', requestedScope: 'person', paths: ['communication/owner'], contradicts: ['projrule'] }), [project]);
    expect(p.supersedes).toEqual(['projrule']);
    expect(p.links).toEqual([{ kind: 'supersedes', id: 'projrule' }]);
  });

  it('person vs project on the same path elsewhere: the project\'s wins (his words)', () => {
    const project = rec('projcode', { scope: 'project', paths: ['engineering/code'], learnedBy: 'agent' });
    const p = placeRecord(base({ speaker: 'owner', requestedScope: 'person', paths: ['engineering'], contradicts: ['projcode'] }), [project]);
    expect(p.supersedes).toEqual([]);
    expect(p.supersededBy).toBe('projcode');
    const person = rec('perscode', { scope: 'person:ayla-test', paths: ['engineering/code'] });
    expect(placeRecord(base({ speaker: 'owner', requestedScope: 'project', contradicts: ['perscode'] }), [person]).supersedes).toEqual(['perscode']);
  });

  it('a layer win across person and project is his alone: anyone else gets only a contradicts link', () => {
    const project = rec('projrule', { scope: 'project', paths: ['communication/owner'], learnedBy: 'person:ayla-test' });
    const person = rec('perscode', { scope: 'person:ayla-test', paths: ['engineering/code'] });
    for (const speaker of ['teammate', 'agent', 'sleep'] as const) {
      const p = placeRecord(base({ speaker, requestedScope: 'person', paths: ['communication/owner'], contradicts: ['projrule'] }), [project]);
      expect(p).toMatchObject({ supersedes: [], links: [{ kind: 'contradicts', id: 'projrule' }] });
      expect(p.supersededBy).toBeUndefined();
      const q = placeRecord(base({ speaker, requestedScope: 'project', contradicts: ['perscode'] }), [person]);
      expect(q).toMatchObject({ supersedes: [], links: [{ kind: 'contradicts', id: 'perscode' }] });
      expect(q.supersededBy).toBeUndefined();
    }
  });

  it('a named id that is not an active index record changes nothing', () => {
    const gone = rec('gone', { status: 'superseded' });
    const p = placeRecord(base({ speaker: 'owner', contradicts: ['gone', 'missing'] }), [gone]);
    expect(p).toMatchObject({ supersedes: [], links: [] });
    expect(p.supersededBy).toBeUndefined();
  });
});
