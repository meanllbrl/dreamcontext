import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendRecordEvent, chainHead, chainOf, deterministicId, foldRecords, leaseHeld, loadFold, parseRecords, readRecords,
  bulletSuperseded, recordKey, recordsDamageLine, resetRecordsMemo, writeRecord, RECORDS_ATTRS_LINE, RECORDS_REL, RECORDS_BAD_REL,
  type RecordEvent,
} from '../../src/lib/records-store.js';

const T = (m: number): string => new Date(Date.UTC(2026, 11, 15, 10, m)).toISOString();

function w(id: string, text: string, at: string, extra: Partial<RecordEvent> = {}): RecordEvent {
  return { eid: `e-${id}-${at}`, id, ev: 'write', at, by: 'agent', kind: 'fact', text, ...extra };
}

function shuffle<X>(xs: X[], seed: number): X[] {
  const a = [...xs];
  let s = seed;
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = s % (i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

function summary(events: RecordEvent[]): string {
  const f = foldRecords(events);
  const recs = [...f.records.values()].map((r) => `${r.id}:${r.status}:${r.supersededBy ?? ''}:${r.confidence}:${r.lastCheckedAt ?? ''}`).sort();
  return JSON.stringify({ recs, bullets: [...f.supersededBullets.keys()].sort(), pairs: f.pairs.map((p) => `${p.kept}>${p.dropped}`).sort(), reviewed: f.reviewed?.commit ?? null });
}

describe('records fold (C4)', () => {
  it('gives the same answer whatever order the lines arrive in', () => {
    const events: RecordEvent[] = [
      w('a', 'Sleep trigger: 60', T(1), { kind: 'value' }),
      w('b', 'Sleep trigger: 100', T(5), { kind: 'value', supersedes: 'a', because: 'owner 15 Dec' }),
      { eid: 'e-c1', id: 'b', ev: 'confirm', at: T(6), by: 'agent', source: 's1' },
      { eid: 'e-c2', id: 'b', ev: 'confirm', at: T(7), by: 'agent', source: 's1' },
      w('c', 'Phone app stays a web app', T(2)),
      w('d', 'Phone app stays a web app, no native shell', T(3)),
      { eid: 'e-bul', id: 'b-0123456789', ev: 'supersede', at: T(4), by: 'agent', successor: 'c' },
      w('k', 'Every 3 days look at paywall impact', T(1), { kind: 'check', every: '3d' }),
      { eid: 'e-k1', id: 'k', ev: 'checked', at: T(8), by: 'sleep' },
      { eid: 'e-k2', id: 'k', ev: 'checked', at: T(3), by: 'sleep' },
      { eid: 'e-r1', id: 'brain', ev: 'reviewed', at: T(9), by: 'sleep', commit: 'abc123' },
      { eid: 'e-r0', id: 'brain', ev: 'reviewed', at: T(2), by: 'sleep', commit: 'old000' },
    ];
    const want = summary(events);
    for (let seed = 1; seed < 25; seed++) expect(summary(shuffle(events, seed))).toBe(want);
    const f = foldRecords(events);
    expect(f.records.get('a')!.status).toBe('superseded');
    expect(f.records.get('a')!.supersededBy).toBe('b');
    expect(f.records.get('b')!.status).toBe('live');
    expect(f.records.get('b')!.confirms).toBe(1); // confirm once per (id, source)
    expect(f.records.get('k')!.lastCheckedAt).toBe(T(8)); // max of checked
    expect(f.reviewed!.commit).toBe('abc123'); // the latest reviewed mark
    expect(f.supersededBullets.has('b-0123456789')).toBe(true);
  });

  it('a duplicated line (union merge) counts once', () => {
    const c: RecordEvent = { eid: 'e-c', id: 'x', ev: 'confirm', at: T(2), by: 'a', source: 'run-1' };
    const f = foldRecords([w('x', 'A fact', T(1)), c, c, { ...c }]);
    expect(f.records.get('x')!.confirms).toBe(1);
  });

  it('two live records with one key: the newer stays, the pair is listed', () => {
    const f = foldRecords([
      w('m1', 'Sleep trigger is 60', T(1), { kind: 'value' }),
      w('m2', 'Sleep trigger is 100', T(2), { kind: 'value' }),
    ]);
    expect(recordKey('value', 'Sleep trigger is 60')).toBe(recordKey('value', 'Sleep trigger: 100'));
    expect(f.records.get('m2')!.status).toBe('live');
    expect(f.records.get('m1')!.status).toBe('superseded');
    expect(f.pairs).toEqual([expect.objectContaining({ kept: 'm2', dropped: 'm1', why: 'same-key' })]);
  });

  it('two successors of one record (a fork): one stays live', () => {
    const f = foldRecords([
      w('o', 'Base theme: light', T(1), { kind: 'value' }),
      w('n1', 'Phone follows the system theme', T(2), { supersedes: 'o' }),
      w('n2', 'The phone always uses dark mode', T(3), { supersedes: 'o' }),
    ]);
    expect(f.records.get('o')!.status).toBe('superseded');
    expect(f.records.get('n2')!.status).toBe('live');
    expect(f.records.get('n1')!.status).toBe('superseded');
    expect(f.pairs.some((p) => p.why === 'fork' && p.kept === 'n2' && p.dropped === 'n1')).toBe(true);
  });

  it('a resolved one-time alert is never reopened by a later write', () => {
    const f = foldRecords([
      w('alert:held-closes', 'Two tasks wait for your close', T(1), { kind: 'alert', alert: { for: 'person:ada' } }),
      { eid: 'e-res', id: 'alert:held-closes', ev: 'resolve', at: T(2), by: 'person:ada', session: 's9', turn: 't3' },
      w('alert:held-closes', 'Two tasks wait for your close', T(5), { kind: 'alert', alert: { for: 'person:ada' }, eid: 'e-late' } as Partial<RecordEvent>),
    ]);
    const a = f.records.get('alert:held-closes')!;
    expect(a.status).toBe('resolved');
    expect(a.resolvedBy).toEqual(expect.objectContaining({ session: 's9', turn: 't3' }));
  });

  it('chains walk newest first, each id once, even through a loop', () => {
    const f = foldRecords([
      w('v1', 'Recall uses e5 per message', T(1), { kind: 'decision' }),
      w('v2', 'Recall per message is keyword only', T(2), { kind: 'decision', supersedes: 'v1', because: 'e5 failed its gate' }),
      w('v3', 'Recall per message is event-scoped', T(3), { kind: 'decision', supersedes: 'v2', because: 'fewer useless files' }),
    ]);
    expect(chainOf(f, 'v3').map((r) => r.id)).toEqual(['v3', 'v2', 'v1']);
    expect(chainHead(f, 'v1')!.id).toBe('v3');
    const loop = foldRecords([w('l1', 'x one', T(1), { supersedes: 'l2' }), w('l2', 'x two', T(2), { supersedes: 'l1' })]);
    expect(chainOf(loop, 'l2').length).toBeLessThanOrEqual(2);
  });

  it('deterministic ids: the same key on two Macs is one id', () => {
    expect(deterministicId('value', 'value:sleep-trigger')).toBe(deterministicId('value', 'value:sleep-trigger'));
    expect(deterministicId('check', 'look at paywall')).toMatch(/^check:/);
  });

  it('a raise lease holds while its session lives, else by time', () => {
    const now = new Date(T(40));
    expect(leaseHeld({ raised: { session: 's', at: T(30) } }, now)).toBe(true);
    expect(leaseHeld({ raised: { session: 's', at: T(1) } }, now)).toBe(false);
    expect(leaseHeld({ raised: { session: 's', at: T(30) } }, now, () => true)).toBe(false);
  });
});

describe('records store on disk', () => {
  let root: string;
  let home: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'records-'));
    home = mkdtempSync(join(tmpdir(), 'records-home-'));
    mkdirSync(join(root, 'core'), { recursive: true });
    resetRecordsMemo();
  });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });

  it('a torn last line is skipped on read; a corrupt interior line is reported and moved by the next write', () => {
    const file = join(root, RECORDS_REL);
    writeFileSync(file, `${JSON.stringify(w('a', 'A fact', T(1)))}\nnot json\n${JSON.stringify(w('b', 'B fact', T(2)))}\n{"eid":"e-half","id":`);
    const r = readRecords(root);
    expect(r.events.map((e) => e.id)).toEqual(['a', 'b']);
    expect(r.bad).toEqual([2]);
    expect(r.torn).toBe(true);
    expect(recordsDamageLine(r)).toContain('1 unreadable line');
    appendRecordEvent(root, w('c', 'C fact', T(3)), { home });
    const after = readRecords(root);
    expect(after.bad).toEqual([]);
    expect(after.torn).toBe(false);
    expect(after.events.map((e) => e.id)).toEqual(['a', 'b', 'c']);
    expect(readFileSync(join(root, RECORDS_BAD_REL), 'utf-8')).toContain('not json');
  });

  it('the first write creates core/.gitattributes with the union line, once', () => {
    writeRecord(root, { text: 'A fact', kind: 'fact', by: 'agent' }, { home });
    writeRecord(root, { text: 'Another, unrelated thing', kind: 'fact', by: 'agent' }, { home });
    const attrs = readFileSync(join(root, 'core', '.gitattributes'), 'utf-8');
    expect(attrs.split('\n').filter((l) => l === RECORDS_ATTRS_LINE)).toHaveLength(1);
  });

  it('refuses to read or write a symlinked store', () => {
    const outside = mkdtempSync(join(tmpdir(), 'records-out-'));
    writeFileSync(join(outside, 'x.jsonl'), `${JSON.stringify(w('a', 'A', T(1)))}\n`);
    symlinkSync(join(outside, 'x.jsonl'), join(root, RECORDS_REL));
    expect(readRecords(root).refused).toContain('symlink');
    expect(() => writeRecord(root, { text: 'B', kind: 'fact', by: 'agent' }, { home })).toThrow();
    rmSync(outside, { recursive: true, force: true });
  });

  it('the write door: near-twin confirms, a changed value supersedes, a reverted value supersedes the head, a retry is a no-op', () => {
    const a = writeRecord(root, { text: 'Sleep trigger: 60', kind: 'value', by: 'agent', session: 's1', turn: '1' }, { home });
    expect(a.action).toBe('write');
    const again = writeRecord(root, { text: 'Sleep trigger: 60', kind: 'value', by: 'agent', session: 's1', turn: '1' }, { home });
    expect(again.action).toBe('noop');
    const conf = writeRecord(root, { text: 'Sleep trigger: 60', kind: 'value', by: 'agent', session: 's2', turn: '4' }, { home });
    expect(conf).toEqual(expect.objectContaining({ action: 'confirm', id: a.id }));
    const b = writeRecord(root, { text: 'Sleep trigger: 100', kind: 'value', by: 'agent', session: 's3', because: 'owner said 100' }, { home });
    expect(b).toEqual(expect.objectContaining({ action: 'supersede', target: a.id }));
    const back = writeRecord(root, { text: 'Sleep trigger: 60', kind: 'value', by: 'agent', session: 's4' }, { home });
    expect(back).toEqual(expect.objectContaining({ action: 'supersede', target: b.id }));
    const { fold } = loadFold(root);
    const live = [...fold.records.values()].filter((r) => r.status === 'live');
    expect(live.map((r) => r.id)).toEqual([back.id]);
    expect(chainOf(fold, back.id).map((r) => r.id)).toEqual([back.id, b.id, a.id]);
  });

  it('an explicit supersede of a bullet id is folded as a superseded bullet', () => {
    const r = writeRecord(root, { text: 'Install is the signed DMG', kind: 'decision', by: 'agent', supersedes: 'b-abcdef0123', because: 'npm exit' }, { home });
    expect(r.action).toBe('supersede');
    expect(loadFold(root).fold.supersededBullets.get('b-abcdef0123')).toEqual(expect.objectContaining({ by: r.id }));
  });

  it('parseRecords ignores blank lines and rejects a write without kind', () => {
    const p = parseRecords(`\n${JSON.stringify({ eid: 'e', id: 'x', ev: 'write', at: T(1), by: 'a', text: 'no kind' })}\n`);
    expect(p.events).toHaveLength(0);
    expect(p.bad).toEqual([2]);
    expect(existsSync(join(root, RECORDS_REL))).toBe(false);
    appendFileSync; // keep import used in older node typings
  });
});

describe('review round 1 fixes (hafiza-yeni-yon end review)', () => {
  let root: string;
  let home: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'records-r1-'));
    home = mkdtempSync(join(tmpdir(), 'records-r1-home-'));
    mkdirSync(join(root, 'core'), { recursive: true });
    resetRecordsMemo();
  });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });

  it('two different facts about one subject both stay live; a value keeps one live value per subject', () => {
    expect(recordKey('fact', 'The dashboard is built with Vite')).not.toBe(recordKey('fact', 'The dashboard is served on port 4173'));
    expect(recordKey('fact', 'Release: from main only')).not.toBe(recordKey('fact', 'Release: signed DMG'));
    expect(recordKey('value', 'Sleep trigger: 100')).toBe(recordKey('value', 'sleep trigger is 60'));
    const a = writeRecord(root, { text: 'The dashboard is built with Vite', kind: 'fact', by: 'agent', session: 's1' }, { home });
    const b = writeRecord(root, { text: 'The dashboard is served on port 4173', kind: 'fact', by: 'agent', session: 's2' }, { home });
    expect(b.action).toBe('write');
    const { fold } = loadFold(root);
    expect(fold.records.get(a.id)!.status).toBe('live');
    expect(fold.records.get(b.id)!.status).toBe('live');
    writeRecord(root, { text: 'Sleep trigger: 60', kind: 'value', by: 'agent', session: 's3' }, { home });
    const v2 = writeRecord(root, { text: 'Sleep trigger: 100', kind: 'value', by: 'agent', session: 's4' }, { home });
    expect(v2.action).toBe('supersede');
  });

  it('a bullet supersede binds to the bullet text: a rewritten bullet reusing the id is live again', () => {
    const sup: RecordEvent = { eid: 'e-s', id: 'r-new', ev: 'write', at: T(1), by: 'agent', kind: 'value', text: 'Sleep trigger: 100', supersedes: 'b-x', targetText: '**Sleep trigger**: 60' };
    const fold = foldRecords([sup]);
    expect(bulletSuperseded(fold, 'b-x', '**Sleep trigger**: 60')).toBe(true);
    expect(bulletSuperseded(fold, 'b-x', '**Sleep trigger**: 80')).toBe(false);
    expect(bulletSuperseded(fold, 'b-x')).toBe(true);
    // A legacy supersede with no text still matches by id.
    const legacy = foldRecords([{ eid: 'e-l', id: 'b-y', ev: 'supersede', at: T(1), by: 'agent' }]);
    expect(bulletSuperseded(legacy, 'b-y', 'anything')).toBe(true);
  });

  it('every review mark is kept, with the events it listed, in order', () => {
    const fold = foldRecords([
      { eid: 'e-r1', id: 'review', ev: 'reviewed', at: T(1), by: 'sleep', commit: 'aaaaaaa', reviewedEids: ['e-1'] },
      { eid: 'e-r2', id: 'review', ev: 'reviewed', at: T(2), by: 'sleep', commit: 'bbbbbbb', reviewedEids: ['e-2'] },
    ]);
    expect(fold.reviews.map((r) => r.commit)).toEqual(['aaaaaaa', 'bbbbbbb']);
    expect(fold.reviews.map((r) => r.reviewedEids)).toEqual([['e-1'], ['e-2']]);
    expect(fold.reviewed!.commit).toBe('bbbbbbb');
  });

  it('never appends through a symlinked records.jsonl.bad', () => {
    const outside = join(home, 'outside.txt');
    writeFileSync(outside, '');
    writeFileSync(join(root, RECORDS_REL), `not json\n${JSON.stringify(w('a', 'A fact', T(1)))}\n`);
    symlinkSync(outside, join(root, RECORDS_BAD_REL));
    expect(() => appendRecordEvent(root, w('b', 'B fact', T(2)), { home })).toThrow(/symlink/);
    expect(readFileSync(outside, 'utf-8')).toBe('');
  });
});

describe('the fold does not depend on clocks agreeing (end review r1)', () => {
  it('a confirm or check stamped before its record was written still counts', () => {
    const write: RecordEvent = { eid: 'e-w', id: 'r-a', ev: 'write', at: T(10), by: 'agent', kind: 'fact', text: 'The queue is Redis' };
    const early: RecordEvent[] = [
      { eid: 'e-c', id: 'r-a', ev: 'confirm', at: T(5), by: 'agent', source: 'session:b' },
      { eid: 'e-k', id: 'r-a', ev: 'checked', at: T(6), by: 'sleep' },
    ];
    for (const order of [[write, ...early], [...early, write]]) {
      const fold = foldRecords(order);
      expect(fold.records.get('r-a')!.confirms).toBe(1);
      expect(fold.records.get('r-a')!.lastCheckedAt).toBe(T(6));
    }
  });
});
