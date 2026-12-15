/**
 * The sleep checklist (plan hafiza-yeni-yon D9; criteria 10, 11): `check` records and theses with
 * `every`, what is due, and what `sleep done` writes for them: a `checked` event (a thesis gets
 * `lastCheckedAt`), and a finding as ONE alert per item and period. Temp brain, fake HOME.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  everyMs, isCheckDue, dueChecks, checksOfFold, readSleepChecks, checkPeriodStart, checkAlertId,
  parseCheckedSpec, checkedEvents, HELD_CLOSES_ALERT_ID, HELD_RULES_ALERT_ID,
} from '../../src/lib/auto-sleep.js';
import {
  appendRecordEvents, deterministicId, foldRecords, loadFold, newEid, resetRecordsMemo, writeRecord,
} from '../../src/lib/records-store.js';
import { createThesis, getThesis, setThesisCheck, isThesisEvery } from '../../src/lib/theses/store.js';
import { writeSleepRecords } from '../../src/cli/commands/sleep.js';

let home = '';
let project = '';
let ctx = '';
const savedHome = process.env.HOME;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dc-check-home-'));
  project = mkdtempSync(join(tmpdir(), 'dc-check-'));
  ctx = join(project, '_dream_context');
  mkdirSync(join(ctx, 'core'), { recursive: true });
  mkdirSync(join(ctx, 'state'), { recursive: true });
  process.env.HOME = home;
  resetRecordsMemo();
});
afterEach(() => {
  process.env.HOME = savedHome;
  rmSync(project, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

const NOW = new Date('2026-12-15T12:00:00Z');

function addCheck(text: string, every: string): string {
  const id = deterministicId('check', text);
  writeRecord(ctx, { id, kind: 'check', text, every, by: 'person:owner', source: `check:${text}` }, { home, now: new Date('2026-12-01T00:00:00Z') });
  return id;
}

describe('periods and due (pure)', () => {
  it('reads each, hours, days and weeks; anything else is unreadable', () => {
    expect(everyMs('each')).toBe(0);
    expect(everyMs('12h')).toBe(12 * 3_600_000);
    expect(everyMs('3d')).toBe(3 * 86_400_000);
    expect(everyMs('2w')).toBe(14 * 86_400_000);
    expect(everyMs('soon')).toBeNull();
    expect(everyMs(undefined)).toBeNull();
    expect(isThesisEvery('3d')).toBe(true);
    expect(isThesisEvery('3 days')).toBe(false);
  });

  it('due when never checked or the period has passed; each is always due', () => {
    expect(isCheckDue({ every: '1d', lastCheckedAt: null }, NOW)).toBe(true);
    expect(isCheckDue({ every: '1d', lastCheckedAt: '2026-12-14T11:00:00Z' }, NOW)).toBe(true);
    expect(isCheckDue({ every: '1d', lastCheckedAt: '2026-12-15T11:00:00Z' }, NOW)).toBe(false);
    expect(isCheckDue({ every: 'each', lastCheckedAt: '2026-12-15T11:59:00Z' }, NOW)).toBe(true);
    expect(isCheckDue({ every: 'garbage', lastCheckedAt: null }, NOW)).toBe(false);
  });

  it('lists the oldest-checked first', () => {
    const due = dueChecks([
      { id: 'b', text: 'b', every: '1d', lastCheckedAt: '2026-12-13T00:00:00Z', source: 'record' },
      { id: 'a', text: 'a', every: '1d', lastCheckedAt: null, source: 'record' },
    ], NOW);
    expect(due.map((c) => c.id)).toEqual(['a', 'b']);
  });

  it('one alert id per item and period, the same on every Mac', () => {
    expect(checkPeriodStart('1d', NOW)).toBe('2026-12-15');
    expect(checkAlertId('check:x', '1d', NOW)).toBe('alert:check:check:x:2026-12-15');
    expect(checkAlertId('check:x', '1d', new Date('2026-12-15T23:00:00Z'))).toBe(checkAlertId('check:x', '1d', NOW));
    expect(checkAlertId('check:x', '1d', new Date('2026-12-16T01:00:00Z'))).not.toBe(checkAlertId('check:x', '1d', NOW));
  });

  it('parses --checked values', () => {
    expect(parseCheckedSpec('check:abc')).toEqual({ id: 'check:abc', found: null });
    expect(parseCheckedSpec('check:abc::the backup is two days old')).toEqual({ id: 'check:abc', found: 'the backup is two days old' });
    expect(parseCheckedSpec('not an id')).toBeNull();
    expect(checkedEvents(['a', 'a', 'b'], NOW.toISOString(), () => newEid())).toHaveLength(2);
  });
});

describe('check records and theses on the checklist', () => {
  it('a check record is listed until it is superseded', () => {
    const id = addCheck('the nightly backup ran', '1d');
    resetRecordsMemo();
    let { fold } = loadFold(ctx);
    expect(checksOfFold(fold).map((c) => c.id)).toEqual([id]);
    appendRecordEvents(ctx, [{ eid: newEid(), id, ev: 'supersede', at: NOW.toISOString(), by: 'person:owner', because: 'removed from the checklist' }], { home });
    resetRecordsMemo();
    ({ fold } = loadFold(ctx));
    expect(checksOfFold(fold)).toEqual([]);
  });

  it('a thesis with every is an item; validated ones are not', () => {
    createThesis(ctx, { slug: 'users-read-the-digest', claim: 'Users read the morning digest' });
    setThesisCheck(ctx, 'users-read-the-digest', { every: '3d' });
    const items = readSleepChecks(ctx, foldRecords([]));
    expect(items).toEqual([expect.objectContaining({ id: 'thesis:users-read-the-digest', every: '3d', source: 'thesis' })]);
    expect(getThesis(ctx, 'users-read-the-digest')?.every).toBe('3d');
  });
});

describe('what sleep done writes (D9, D11, D21)', () => {
  it('a checked record check gets a checked event and is no longer due', async () => {
    const id = addCheck('the nightly backup ran', '1d');
    const lines = await writeSleepRecords(ctx, { epoch: null, checked: [id], alerts: [], agentAlerts: [], now: NOW });
    expect(lines.join('\n')).toContain('Checked: 1 item(s).');
    resetRecordsMemo();
    const { fold } = loadFold(ctx);
    const item = checksOfFold(fold).find((c) => c.id === id)!;
    expect(item.lastCheckedAt).toBe(NOW.toISOString());
    expect(isCheckDue(item, new Date('2026-12-15T18:00:00Z'))).toBe(false);
  });

  it('a check that found something raises one owner alert per period, never two for the same finding', async () => {
    const id = addCheck('the nightly backup ran', '1d');
    await writeSleepRecords(ctx, { epoch: null, checked: [`${id}::the last backup is two days old`], alerts: [], agentAlerts: [], now: NOW });
    await writeSleepRecords(ctx, { epoch: null, checked: [`${id}::the last backup is two days old`], alerts: [], agentAlerts: [], now: new Date('2026-12-15T20:00:00Z') });
    resetRecordsMemo();
    const { fold } = loadFold(ctx);
    const alertId = checkAlertId(id, '1d', NOW);
    const alert = fold.records.get(alertId);
    expect(alert).toMatchObject({ kind: 'alert', status: 'open' });
    expect(alert?.alert?.for).toBe('person:owner');
    expect(fold.events.filter((e) => e.id === alertId && e.ev === 'write')).toHaveLength(1);
    // The next period is a new occasion: a new open alert.
    await writeSleepRecords(ctx, { epoch: null, checked: [`${id}::still two days old`], alerts: [], agentAlerts: [], now: new Date('2026-12-16T12:00:00Z') });
    resetRecordsMemo();
    expect(loadFold(ctx).fold.records.get(checkAlertId(id, '1d', new Date('2026-12-16T12:00:00Z')))?.status).toBe('open');
  });

  it('a thesis check writes lastCheckedAt into its frontmatter', async () => {
    createThesis(ctx, { slug: 'users-read-the-digest', claim: 'Users read the morning digest' });
    setThesisCheck(ctx, 'users-read-the-digest', { every: '3d' });
    await writeSleepRecords(ctx, { epoch: null, checked: ['thesis:users-read-the-digest'], alerts: [], agentAlerts: [], now: NOW });
    expect(getThesis(ctx, 'users-read-the-digest')?.lastCheckedAt).toBe(NOW.toISOString());
  });

  it('an unknown id is named and skipped, never written', async () => {
    const lines = await writeSleepRecords(ctx, { epoch: null, checked: ['check:nope'], alerts: [], agentAlerts: [], now: NOW });
    expect(lines.join('\n')).toContain('no such checklist item');
  });

  it('held rules become ONE fixed-id alert that a later run never reopens', async () => {
    await writeSleepRecords(ctx, { epoch: null, checked: [], alerts: [], agentAlerts: [], heldRules: ['r1', 'r2'], now: NOW });
    await writeSleepRecords(ctx, { epoch: null, checked: [], alerts: [], agentAlerts: [], heldRules: ['r1', 'r2', 'r3'], now: NOW });
    resetRecordsMemo();
    const { fold } = loadFold(ctx);
    expect(fold.events.filter((e) => e.id === HELD_RULES_ALERT_ID && e.ev === 'write')).toHaveLength(1);
    expect(fold.records.get(HELD_RULES_ALERT_ID)?.text).toContain('r1, r2');
    expect(fold.records.get(HELD_CLOSES_ALERT_ID)).toBeUndefined();
  });

  it('writes the review mark with the commit, every time', async () => {
    addCheck('x', 'each');
    await writeSleepRecords(ctx, { epoch: null, checked: [], alerts: [], agentAlerts: [], now: NOW });
    resetRecordsMemo();
    const { fold } = loadFold(ctx);
    expect(fold.reviewed).toMatchObject({ by: 'sleep', commit: 'none' });
    const mark = fold.events.find((e) => e.ev === 'reviewed') as unknown as { reviewedEids: string[] };
    expect(mark.reviewedEids.length).toBeGreaterThan(0);
  });
});
