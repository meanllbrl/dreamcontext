/**
 * A row of a retired kind is never shown: the cloud recall index row (`recall-index-stopped`, cloud
 * recall left on 17 Dec) an older build may have left in the inbox file is filtered out on read.
 * Fixture project and HOME: fictional, temp.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listInboxRows, raiseInboxRow, type NewInboxRow } from '../../src/lib/owner-inbox.js';

let tmp: string;
let home: string;
let project: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-inbox-retired-'));
  home = join(tmp, 'home');
  project = join(tmp, 'lantern');
  mkdirSync(home, { recursive: true });
  mkdirSync(join(project, '_dream_context'), { recursive: true });
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe('owner inbox: retired kinds', () => {
  it('a recall-index-stopped row is never listed; a live row next to it is', () => {
    const now = new Date('2026-12-17T09:00:00Z');
    const retired = { kind: 'recall-index-stopped', ref: '', agent: null, title: 'Index stopped', actions: ['update-index'], dedupeKey: 'recall-index' } as unknown as NewInboxRow;
    raiseInboxRow(project, retired, home, now);
    raiseInboxRow(project, { kind: 'task-review', ref: 'oven-schedule', agent: null, title: 'Review oven-schedule', actions: ['review'], dedupeKey: 'review:oven-schedule' }, home, now);
    expect(listInboxRows(project, home, now).map((r) => r.kind)).toEqual(['task-review']);
  });
});
