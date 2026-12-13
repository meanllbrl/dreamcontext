/**
 * sohbet-anlik-acilis review r1 (edge-cases, class outbox-mark-lost): "this send only waits for
 * the wire" stays true through every path a row takes: the composer's steer fallback during a
 * return check, the respawn's carry, and the restore after a reload (phone-parked-queue-store).
 * The rule lives in ONE place, the session's `enqueue`.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withoutOutbox, type QueuedMessage } from '../../dashboard/src/components/sleepy/chat/chatQueue';

const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('withoutOutbox (pure)', () => {
  it('turns every outbox row into an ordinary row and keeps the rest as they are', () => {
    const q: QueuedMessage[] = [
      { id: 'a', text: 'bir', ts: 1, steerWhenPossible: true, outbox: true },
      { id: 'b', text: 'iki', ts: 2 },
    ];
    expect(withoutOutbox(q)).toEqual([{ id: 'a', text: 'bir', ts: 1, steerWhenPossible: true }, { id: 'b', text: 'iki', ts: 2 }]);
  });
  it('with `due`, only the rows whose own bound passed turn; a later row keeps its bubble (r2)', () => {
    const q: QueuedMessage[] = [
      { id: 'a', text: 'bir', ts: 1, outbox: true },
      { id: 'b', text: 'iki', ts: 2, outbox: true },
    ];
    expect(withoutOutbox(q, new Set(['a']))).toEqual([{ id: 'a', text: 'bir', ts: 1 }, { id: 'b', text: 'iki', ts: 2, outbox: true }]);
    expect(withoutOutbox(q, new Set(['gone']))).toBe(q);
  });
  it('a queue with no outbox row is returned as it is (no redraw)', () => {
    const q: QueuedMessage[] = [{ id: 'b', text: 'iki', ts: 2 }];
    expect(withoutOutbox(q)).toBe(q);
  });
});

describe('the session derives the mark once, for every caller', () => {
  const session = src('dashboard/src/components/sleepy/chatSession.ts');
  it('a steer fallback held back by nothing but the wire is his bubble', () => {
    expect(session).toMatch(/const wireOnly = !!opts\?\.steerWhenPossible && !opts\?\.resubmit && !conv\.queuePaused && !socketReady\(\)\s*&& queue\.canSteer\(\{ busy: session\.busy, asking: session\.asking, ended: !!conv\.exited \|\| !!conv\.authRequired, socketOpen: true \}\);/);
    expect(session).toMatch(/const outbox = !!opts\?\.outbox \|\| wireOnly;/);
    expect(session).toMatch(/queue\.appendQueued\(conv\.queued, text, qid, Date\.now\(\), \{ \.\.\.opts, outbox \}\)/);
  });
  it('the bound is armed for every outbox row, restored ones included, each from its own start (r2)', () => {
    expect(session).toMatch(/if \(outbox\) armOutboxBound\(\);/);
    expect(session).toMatch(/if \(conv\.queued\.some\(\(q\) => q\.outbox\)\) armOutboxBound\(\);/);
    expect(session).toMatch(/const outboxSince = new Map<string, number>\(\);/);
    expect(session).toMatch(/if \(!outboxSince\.has\(q\.id\)\) outboxSince\.set\(q\.id, now\);/);
    expect(session).toMatch(/if \(at - since >= CONNECT_TIMEOUT_MS\) due\.add\(id\);/);
    expect(session).toMatch(/queue\.withoutOutbox\(conv\.queued, due\)/);
    expect(session).toMatch(/Math\.max\(0, first \+ CONNECT_TIMEOUT_MS - now\)/);
    expect(session).toMatch(/if \(outboxTimer\) armOutboxBound\(\);/);
    expect(session).toMatch(/\.\.\.\(r\.outbox \? \{ outbox: true as const \} : \{\}\)/);
  });
});

describe('a respawn carries the mark', () => {
  const surface = src('dashboard/src/components/sleepy/AgentSurface.tsx');
  it('the carried rows keep steerWhenPossible and outbox', () => {
    expect(surface).toMatch(/rows: oldQueued\.filter\(\(q\) => !q\.resubmit\)\.map\(\(q\) => \(\{ text: q\.text, \.\.\.\(q\.steerWhenPossible \? \{ steerWhenPossible: true as const \} : \{\}\), \.\.\.\(q\.outbox \? \{ outbox: true as const \} : \{\}\) \}\)\)/);
    expect(surface).toMatch(/for \(const r of queued\.rows\) next\.enqueue\(r\.text, r\.steerWhenPossible \|\| r\.outbox \? \{ steerWhenPossible: !!r\.steerWhenPossible, outbox: !!r\.outbox \} : undefined\);/);
  });
});
