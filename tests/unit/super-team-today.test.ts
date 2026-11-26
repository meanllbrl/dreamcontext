/**
 * Task bekleyen-sonra C8: an AI Team member's jobs in the owner's Today column. A job still open
 * is a Working row; a job that ended TODAY (`endedAt ?? toldEndAt`) is a Done today row; an
 * ending on an earlier day is not drawn; a job whose `open` stayed set after its ending was noted
 * never sits in Working. Real record shapes (a run job records its ending as `toldEndAt` with
 * `open` deleted; a reply job sets `endedAt` and `outcome`). Fictional project.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { teamTodayRows } from '../../src/lib/super/team.js';
import type { SuperTeamJob } from '../../src/lib/super/types.js';

let dir: string;
let root: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'super-team-today-'));
  root = join(dir, 'acme', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const NOW = new Date(2026, 10, 26, 15, 0, 0).getTime();
const HOUR = 60 * 60 * 1000;
const job = (id: string, over: Partial<SuperTeamJob> = {}): SuperTeamJob => ({
  id, member: 'rota', runId: `run-${id}`, jobKind: 'run', queued: false, brief: `Acme brief ${id}`, startedAt: NOW - 2 * HOUR, ...over,
});

describe('teamTodayRows (C8)', () => {
  it('an open run job is a Working row with its member and brief', () => {
    const rows = teamTodayRows(root, { team: [job('team-a', { open: true })] }, NOW);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'team-a', member: 'rota', brief: 'Acme brief team-a' });
    expect(['running', 'queued', 'asking']).toContain(rows[0].status);
    expect(rows[0].endedAt).toBeUndefined();
    // Pressing the row opens the member's one stage card.
    expect(rows[0].card).toMatch(/^team-[0-9a-f]{12}$/);
  });

  it('a run job that ended today (toldEndAt, no endedAt, open deleted) is Done today', () => {
    const rows = teamTodayRows(root, { team: [job('team-b', { told: 'stuck', concluded: 'lost', toldEndAt: NOW - HOUR })] }, NOW);
    expect(rows).toEqual([expect.objectContaining({ id: 'team-b', status: 'failed', endedAt: NOW - HOUR })]);
  });

  it('a run job that ended yesterday is not drawn', () => {
    const yesterday = new Date(2026, 10, 25, 22, 0, 0).getTime();
    expect(teamTodayRows(root, { team: [job('team-c', { told: 'stuck', concluded: 'lost', toldEndAt: yesterday })] }, NOW)).toEqual([]);
  });

  it('a reply job with endedAt today and its outcome is Done today', () => {
    const rows = teamTodayRows(root, { team: [job('team-d', { jobKind: 'reply', outcome: 'done', deliveredAt: NOW - 90 * 60_000, endedAt: NOW - HOUR })] }, NOW);
    expect(rows).toEqual([expect.objectContaining({ id: 'team-d', status: 'done', endedAt: NOW - HOUR })]);
  });

  it('a job whose open stayed set after its ending was noted never sits in Working', () => {
    const rows = teamTodayRows(root, { team: [job('team-e', { open: true, concluded: 'lost', told: 'stuck', toldEndAt: NOW - HOUR })] }, NOW);
    expect(rows.map((r) => r.status)).toEqual(['failed']);
    const old = new Date(2026, 10, 24, 10, 0, 0).getTime();
    expect(teamTodayRows(root, { team: [job('team-f', { open: true, concluded: 'lost', told: 'stuck', toldEndAt: old })] }, NOW)).toEqual([]);
  });

  it('a chain shows once: the newest job of the conversation stands for it', () => {
    const rows = teamTodayRows(root, { team: [job('team-h', { open: true, followUpOf: 'team-g' }), job('team-g', { told: 'stuck', concluded: 'lost', toldEndAt: NOW - HOUR })] }, NOW);
    expect(rows.map((r) => r.id)).toEqual(['team-h']);
  });
});
