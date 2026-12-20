/**
 * A queued create/push for a task whose file is gone can never replay: kept, it pins the queue's
 * "waiting since" date forever (seen on a real brain: two ops from a deleted task held it for
 * four months). `dropWritesForMissing` drops those writes and keeps the delete op, which carries
 * the remoteId and closes the remote item by itself. Fixture vault: fictional.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SyncLedger, resetSyncStateMemo, type QueueOp } from '../../src/lib/task-backend/sync-state.js';

let ctx: string;
const queuePath = () => join(ctx, 'state', '.tasks-queue.json');

beforeEach(() => {
  ctx = realpathSync(mkdtempSync(join(tmpdir(), 'dc-queue-missing-')));
  mkdirSync(join(ctx, 'state'), { recursive: true });
  resetSyncStateMemo();
});
afterEach(() => rmSync(ctx, { recursive: true, force: true }));

describe('dropWritesForMissing', () => {
  it('drops the gone task\'s create and push ops, keeps its delete op and every other task', () => {
    const ops: QueueOp[] = [
      { id: 'a', kind: 'create', slug: 'lantern-gone', ts: 1 },
      { id: 'b', kind: 'push', slug: 'lantern-gone', ts: 2 },
      { id: 'c', kind: 'delete', slug: 'lantern-gone', ts: 3, remoteId: '41' },
      { id: 'd', kind: 'push', slug: 'lantern-kept', ts: 4 },
    ];
    writeFileSync(queuePath(), JSON.stringify(ops, null, 2) + '\n');
    new SyncLedger(ctx).dropWritesForMissing('lantern-gone');
    const left = JSON.parse(readFileSync(queuePath(), 'utf-8')) as QueueOp[];
    expect(left.map((o) => o.id)).toEqual(['c', 'd']);
  });

  it('writes nothing when the slug has no queued writes', () => {
    const ops: QueueOp[] = [{ id: 'd', kind: 'push', slug: 'lantern-kept', ts: 4 }];
    const raw = JSON.stringify(ops, null, 2) + '\n';
    writeFileSync(queuePath(), raw);
    new SyncLedger(ctx).dropWritesForMissing('lantern-other');
    expect(readFileSync(queuePath(), 'utf-8')).toBe(raw);
  });
});
