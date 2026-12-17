import { mkdirSync as mkdirForMark } from 'node:fs';
import { join as joinForMark } from 'node:path';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';
import { rmSync as rmForMark } from 'node:fs';

/** This suite expects the new memory (plan hafiza-v2-ayar): its brain carries the V2 mark. */
function markMemoryV2(contextRoot: string): void {
  mkdirForMark(joinForMark(contextRoot, 'core'), { recursive: true });
  writeMemoryV2Mark(contextRoot, { by: 'test' });
}
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMemoryIndex, resetMemoryIndexMemo, soulBulletRecords } from '../../src/lib/memory-index.js';
import { bulletId, bulletLead } from '../../src/lib/memory-record.js';
import { buildCorpus } from '../../src/lib/recall.js';
import { RECORDS_REL, resetRecordsMemo, type RecordEvent } from '../../src/lib/records-store.js';

const T = (m: number): string => new Date(Date.UTC(2026, 11, 15, 9, m)).toISOString();
const line = (e: RecordEvent): string => `${JSON.stringify(e)}\n`;

describe('memory index reads the records fold (C4 readers)', () => {
  let root: string;
  let home: string;
  const memoryBullet = '**npm is being exited**: 0.50.2 is the last npm release.';
  const soulBullet = '**Cheap context**; CLI over agent editing.';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'mi-records-'));
    home = mkdtempSync(join(tmpdir(), 'mi-home-'));
    mkdirSync(join(root, 'core'), { recursive: true });
    markMemoryV2(root);
    mkdirSync(join(root, 'knowledge'), { recursive: true });
    // A roster: two people, so a person gate is real (an alert for one never reaches the other).
    mkdirSync(join(root, 'people'), { recursive: true });
    writeFileSync(join(root, 'people', 'people.json'), JSON.stringify({ people: { ada: { name: 'Ada', emails: [] }, ali: { name: 'Ali', emails: [] } } }));
    writeFileSync(join(root, 'core', '0.soul.md'), `---\nname: x\n---\n## Core Principles\n\n- ${soulBullet}\n`);
    writeFileSync(join(root, 'core', '2.memory.md'), `---\nname: m\n---\n## Technical Decisions\n\n- ${memoryBullet}\n- **Branch model**: dev, beta, main.\n`);
    const memId = bulletId('core/2.memory.md', 'Technical Decisions', bulletLead(`- ${memoryBullet}`), 0);
    const events: RecordEvent[] = [
      { eid: 'e1', id: 'r-fact1', ev: 'write', at: T(1), by: 'agent', kind: 'fact', text: 'The phone app stays a web app', paths: ['engineering/release'] },
      { eid: 'e2', id: 'r-dec1', ev: 'write', at: T(2), by: 'agent', kind: 'decision', text: 'Install is the signed DMG, npm is gone', supersedes: memId, because: 'npm suspended' },
      { eid: 'e3', id: 'r-old', ev: 'write', at: T(3), by: 'agent', kind: 'value', text: 'Sleep trigger: 60' },
      { eid: 'e4', id: 'r-new', ev: 'write', at: T(4), by: 'agent', kind: 'value', text: 'Sleep trigger: 100', supersedes: 'r-old' },
      { eid: 'e5', id: 'r-mine', ev: 'write', at: T(5), by: 'person:ali', kind: 'fact', text: 'Ali likes short replies', scope: 'person:ali' },
      { eid: 'e6', id: 'alert:x', ev: 'write', at: T(6), by: 'sleep', kind: 'alert', text: 'Two tasks wait for your close', alert: { for: 'person:ada' } },
      { eid: 'e7', id: 'check:y', ev: 'write', at: T(7), by: 'sleep', kind: 'check', text: 'Look at paywall impact', every: '3d' },
    ];
    writeFileSync(join(root, RECORDS_REL), events.map(line).join(''));
    resetRecordsMemo();
    resetMemoryIndexMemo();
  });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });

  it('maps kinds to types, carries confidence, gates person records and alerts', () => {
    const { records, notes } = buildMemoryIndex(root, { gate: 'ada', home });
    const byId = new Map(records.map((r) => [r.id, r]));
    expect(byId.get('r-fact1')!.type).toBe('reference');
    expect(byId.get('r-fact1')!.paths).toEqual(['engineering/release']);
    expect(byId.get('r-fact1')!.confidence).toBeGreaterThan(0);
    expect(byId.get('r-dec1')!.type).toBe('decision');
    expect(byId.get('r-old')!.status).toBe('superseded');
    expect(byId.get('r-new')!.status).toBe('active');
    expect(byId.has('r-mine')).toBe(false); // another person's record
    expect(byId.get('alert:x')!.type).toBe('check');
    expect(byId.get('check:y')!.type).toBe('check');
    expect(notes.filter((n) => n.includes('records'))).toEqual([]);
    // Ali's own index holds his record, never Ada's alert.
    const ali = new Map(buildMemoryIndex(root, { gate: 'ali', home }).records.map((r) => [r.id, r]));
    expect(ali.get('r-mine')!.scope).toBe('person:ali');
    expect(ali.has('alert:x')).toBe(false);
  });

  it('memory V1 (no mark, plan hafiza-v2-ayar): the index never reads the records fold', () => {
    rmForMark(join(root, 'core', 'memory.json'));
    resetMemoryIndexMemo();
    const { records } = buildMemoryIndex(root, { gate: 'ada', home });
    expect(records.some((r) => r.id === 'r-fact1' || r.source.file === RECORDS_REL)).toBe(false);
    expect(records.every((r) => r.status !== 'superseded')).toBe(true);
    expect(records.length).toBeGreaterThan(0);
  });

  it('a bullet a record superseded is superseded in the index, never from the sidecar', () => {
    const { records } = buildMemoryIndex(root, { gate: null, home });
    const bullets = records.filter((r) => r.source.file === 'core/2.memory.md');
    expect(bullets.find((b) => b.title.startsWith('npm is being exited'))!.status).toBe('superseded');
    expect(bullets.find((b) => b.title.startsWith('Branch model'))!.status).toBe('active');
    expect(soulBulletRecords(root, null).every((r) => r.status === 'active')).toBe(true);
  });

  it('the corpus holds live records as docs, never superseded ones, checks or alerts, and drops the replaced bullet text', () => {
    const docs = buildCorpus(root);
    const slugs = new Set(docs.map((d) => d.slug));
    expect(slugs.has('record#r-fact1')).toBe(true);
    expect(slugs.has('record#r-new')).toBe(true);
    expect(slugs.has('record#r-old')).toBe(false);
    expect(slugs.has('record#alert:x')).toBe(false);
    expect(slugs.has('record#check:y')).toBe(false);
    const fact = docs.find((d) => d.slug === 'record#r-fact1')!;
    expect(fact.memory?.confidence).toBeGreaterThan(0);
    const mem = docs.filter((d) => d.relPath === 'core/2.memory.md');
    expect(mem.some((d) => d.body.includes('npm is being exited'))).toBe(false);
    expect(mem.some((d) => d.body.includes('Branch model'))).toBe(true);
  });
});

describe('owner alerts reach the owner on every brain shape (end review r1, owner-alert-addressing)', () => {
  it('person:owner is the roster owner, every session on a rosterless brain, and never a teammate', async () => {
    const { liveIndexRecords } = await import('../../src/lib/memory-index.js');
    const { foldRecords } = await import('../../src/lib/records-store.js');
    const fold = foldRecords([{ eid: 'e1', id: 'alert:held-closes', ev: 'write', at: T(1), by: 'sleep', kind: 'alert', text: 'Two tasks wait for your close', alert: { for: 'person:owner' } }]);
    const has = (gate: string | null, who: { roster: boolean; ownerSlug: string | null }): boolean => liveIndexRecords(fold, gate, who).some((r) => r.id === 'alert:held-closes');
    expect(has(null, { roster: false, ownerSlug: null })).toBe(true);
    expect(has('ada', { roster: true, ownerSlug: 'ada' })).toBe(true);
    expect(has('ali', { roster: true, ownerSlug: 'ada' })).toBe(false);
    expect(has(null, { roster: true, ownerSlug: 'ada' })).toBe(false);
  });
});
