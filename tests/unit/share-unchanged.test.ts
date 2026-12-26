/**
 * The Mac app's window held about 200 whole copies of the Super Agent's record (owner, 24 and 25
 * Dec 2026: it froze after hours open). Each push must share with the record before it every part
 * it did not change, so an older record still pointed at costs only the difference.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { shareUnchanged } from '../../dashboard/src/lib/shareUnchanged.js';
import { MAIN_SUPER, dropSuperRecords, writeSuperRecord } from '../../dashboard/src/components/sleepy/super/superRecordStore.js';
import type { SuperStateView } from '../../dashboard/src/lib/superTypes.js';

const pane = {};
afterEach(() => dropSuperRecords('v', pane));

/** A record as the socket delivers it: parsed afresh, so nothing in it is shared with another. */
const push = (over: Record<string, unknown> = {}) => JSON.parse(JSON.stringify({
  v: 1, vault: 'v', session: 's', enabled: true,
  children: Object.fromEntries(Array.from({ length: 130 }, (_, i) => [`c${i}`, { sessionId: `c${i}`, brief: `Lane ${i}`, startedAt: i, context: { origin: { ref: `o${i}` } } }])),
  queue: Array.from({ length: 200 }, (_, i) => ({ id: `q${i}`, state: 'done', createdAt: i })),
  ownerBatches: ['a', 'b'], ...over,
})) as SuperStateView;

/** Every object of these records, each counted once. */
function objectsIn(records: unknown[]): number {
  const seen = new Set<object>();
  const walk = (v: unknown) => { if (typeof v !== 'object' || v === null || seen.has(v)) return; seen.add(v); Object.values(v).forEach(walk); };
  records.forEach(walk);
  return seen.size;
}

describe('the Super record a window holds', () => {
  it('costs one copy and the changes, however many older ones are still pointed at', () => {
    const kept: unknown[] = [];
    for (let i = 0; i < 50; i++) {
      const next = push();
      next.children.c7 = { ...next.children.c7, brief: `Lane 7, step ${i}` };
      kept.push(writeSuperRecord('v', MAIN_SUPER, next, pane));
    }
    expect(new Set(kept).size).toBe(50);
    // One copy is about 600 objects; fifty unshared ones are 30,000.
    expect(objectsIn(kept)).toBeLessThan(1000);
    expect(kept[49]).toEqual({ ...push(), children: { ...push().children, c7: { ...push().children.c7, brief: 'Lane 7, step 49' } } });
    expect((kept[0] as SuperStateView).children.c7.brief).toBe('Lane 7, step 0');
  });

  it('still tells its readers of every write, a same-content one included', () => {
    const a = writeSuperRecord('v', MAIN_SUPER, push(), pane);
    const b = writeSuperRecord('v', MAIN_SUPER, push(), pane);
    expect(b).not.toBe(a);
    expect(b).toEqual(a);
    expect(b!.children).toBe(a!.children);
  });
});

describe('shareUnchanged', () => {
  it('matches rows by id when a capped list drops its oldest', () => {
    const a = push().queue;
    const b = [...push().queue.slice(1), { ...push().queue[0], id: 'q200' }];
    const out = shareUnchanged(a, b);
    expect(out).toEqual(b);
    expect(out[0]).toBe(a[1]);
    expect(out[198]).toBe(a[199]);
  });

  it('answers exactly what came: removed keys, new order, nulls, changed kinds', () => {
    const cases: [unknown, unknown][] = [
      [{ a: 1, b: { c: 2 } }, { b: { c: 2 } }],
      [{ a: undefined }, { b: undefined }],
      [{ a: [1, 2, 3] }, { a: [1, 2] }],
      [{ a: [1, 2] }, { a: { 0: 1, 1: 2 } }],
      [{ a: { b: 1 } }, { a: null }],
      [null, { a: 1 }],
      [[{ id: 'x', n: 1 }, { id: 'y', n: 2 }], [{ id: 'y', n: 2 }, { id: 'x', n: 1 }]],
      [[{ id: 'x' }], [{ id: 'x' }, { id: 'x' }]],
    ];
    for (const [prev, next] of cases) {
      const before = JSON.stringify([prev, next]);
      expect(shareUnchanged(prev, next)).toStrictEqual(next);
      expect(JSON.stringify([prev, next])).toBe(before);
    }
  });
});
