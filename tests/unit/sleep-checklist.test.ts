/**
 * The sleep checklist (plan hafiza-yeni-yon D9; criteria 10, 11): `check` records and theses with
 * `every`, what is due, and what `sleep done` writes for them: a `checked` event (a thesis gets
 * `lastCheckedAt`), and a finding as ONE alert per item and period. Temp brain, fake HOME.
 */
import { mkdirSync as mkdirForMark } from 'node:fs';
import { join as joinForMark } from 'node:path';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';

/** This suite expects the new memory (plan hafiza-v2-ayar): its brain carries the V2 mark. */
function markMemoryV2(contextRoot: string): void {
  mkdirForMark(joinForMark(contextRoot, 'core'), { recursive: true });
  writeMemoryV2Mark(contextRoot, { by: 'test' });
}
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  everyMs, isCheckDue, dueChecks, checksOfFold, readSleepChecks, checkPeriodStart, checkAlertId,
  parseCheckedSpec, checkedEvents, HELD_CLOSES_ALERT_ID, HELD_RULES_ALERT_ID, READY_TO_CLOSE_ALERT_ID,
  planSleepAlert, planCheckAdd, sleepAlertId, alertTextHash,
} from '../../src/lib/auto-sleep.js';
import {
  appendRecordEvents, deterministicId, foldRecords, loadFold, newEid, resetRecordsMemo, writeRecord,
} from '../../src/lib/records-store.js';
import { createThesis, getThesis, setThesisCheck, isThesisEvery } from '../../src/lib/theses/store.js';
import { writeSleepRecords } from '../../src/cli/commands/sleep.js';
import { PACKET_JSON_REL } from '../../src/lib/sleep-packet.js';
import { writeFileSync } from 'node:fs';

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
  markMemoryV2(ctx);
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

  it('one alert id per item and window, the same on every Mac; the window is a full ISO time', () => {
    expect(checkPeriodStart('1d', NOW)).toBe('2026-12-15T00:00:00.000Z');
    expect(checkAlertId('check:x', '1d', NOW)).toBe('alert:check:check:x:2026-12-15T00:00:00.000Z');
    expect(checkAlertId('check:x', '1d', new Date('2026-12-15T23:00:00Z'))).toBe(checkAlertId('check:x', '1d', NOW));
    expect(checkAlertId('check:x', '1d', new Date('2026-12-16T01:00:00Z'))).not.toBe(checkAlertId('check:x', '1d', NOW));
  });

  it('two windows of one day are two alerts (12h at 01:00 and at 13:00)', () => {
    const a = checkAlertId('check:x', '12h', new Date('2026-12-15T01:00:00Z'));
    const b = checkAlertId('check:x', '12h', new Date('2026-12-15T13:00:00Z'));
    expect(a).not.toBe(b);
    expect(checkAlertId('check:x', '6h', new Date('2026-12-15T01:00:00Z'))).not.toBe(checkAlertId('check:x', '6h', new Date('2026-12-15T07:00:00Z')));
  });

  it('an each item has no window: its occasion is the sleep run', () => {
    expect(checkAlertId('check:x', 'each', NOW, 'run-a')).toBe('alert:check:check:x:run-a');
    expect(checkAlertId('check:x', 'each', NOW, 'run-a')).not.toBe(checkAlertId('check:x', 'each', NOW, 'run-b'));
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

describe('sleep check add after a remove (end review: single-use ids)', () => {
  const removeCheck = (id: string) => appendRecordEvents(ctx, [{ eid: newEid(), id, ev: 'supersede', at: NOW.toISOString(), by: 'person:owner', because: 'removed from the checklist' }], { home });

  it('a removed check comes back as its next generation, the same id on every Mac', () => {
    const id = addCheck('the nightly backup ran', '1d');
    resetRecordsMemo();
    expect(planCheckAdd(loadFold(ctx).fold, 'the nightly backup ran', '1d')).toEqual({ action: 'noop', id });
    removeCheck(id);
    resetRecordsMemo();
    const plan = planCheckAdd(loadFold(ctx).fold, 'the nightly backup ran', '1d');
    expect(plan).toEqual({ action: 'write', id: `${id}.2` });
  });

  it('a new every on a live check updates it', () => {
    const id = addCheck('the nightly backup ran', '1d');
    resetRecordsMemo();
    expect(planCheckAdd(loadFold(ctx).fold, 'the nightly backup ran', '12h')).toEqual({ action: 'update', id });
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

  it('a check that found something raises one owner alert per window, never two for the same finding', async () => {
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
    // The next window is a new occasion: a new open alert.
    await writeSleepRecords(ctx, { epoch: null, checked: [`${id}::still two days old`], alerts: [], agentAlerts: [], now: new Date('2026-12-16T12:00:00Z') });
    resetRecordsMemo();
    expect(loadFold(ctx).fold.records.get(checkAlertId(id, '1d', new Date('2026-12-16T12:00:00Z')))?.status).toBe('open');
  });

  it('two due runs of a 12h check on one day leave two alerts, even after he answered the first', async () => {
    const id = addCheck('the queue drained', '12h');
    const morning = new Date('2026-12-15T01:00:00Z');
    const evening = new Date('2026-12-15T13:00:00Z');
    await writeSleepRecords(ctx, { epoch: null, checked: [`${id}::3 jobs stuck`], alerts: [], agentAlerts: [], now: morning });
    resetRecordsMemo();
    resolve(checkAlertId(id, '12h', morning));
    resetRecordsMemo();
    await writeSleepRecords(ctx, { epoch: null, checked: [`${id}::5 jobs stuck`], alerts: [], agentAlerts: [], now: evening });
    resetRecordsMemo();
    expect(loadFold(ctx).fold.records.get(checkAlertId(id, '12h', evening))?.status).toBe('open');
  });

  it('an each check finding something in two sleep runs leaves two alerts', async () => {
    const id = addCheck('no secret in the diff', 'each');
    await writeSleepRecords(ctx, { epoch: null, checked: [`${id}::a token in config`], alerts: [], agentAlerts: [], run: 'run-a', now: NOW });
    await writeSleepRecords(ctx, { epoch: null, checked: [`${id}::a token in config`], alerts: [], agentAlerts: [], run: 'run-b', now: NOW });
    resetRecordsMemo();
    const ids = [...loadFold(ctx).fold.records.keys()].filter((k) => k.startsWith(`alert:check:${id}:`));
    expect(ids.sort()).toEqual([`alert:check:${id}:run-a`, `alert:check:${id}:run-b`]);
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

  const held = (fold: ReturnType<typeof loadFold>['fold']) => [...fold.records.values()].filter((r) => r.kind === 'alert' && r.id.startsWith(HELD_RULES_ALERT_ID));
  const resolve = (id: string) => appendRecordEvents(ctx, [{ eid: newEid(), id, ev: 'resolve', at: '2026-12-15T13:00:00Z', by: 'person:owner' }], { home });

  it('held rules are ONE open alert: a longer list updates it, never a second one', async () => {
    await writeSleepRecords(ctx, { epoch: null, checked: [], alerts: [], agentAlerts: [], heldRules: ['r1', 'r2'], now: NOW });
    await writeSleepRecords(ctx, { epoch: null, checked: [], alerts: [], agentAlerts: [], heldRules: ['r1', 'r2', 'r3'], now: NOW });
    resetRecordsMemo();
    const { fold } = loadFold(ctx);
    const open = held(fold).filter((r) => r.status === 'open');
    expect(open).toHaveLength(1);
    expect(open[0]!.text).toContain('r1, r2, r3');
    expect([...fold.records.keys()].some((k) => k.startsWith(HELD_CLOSES_ALERT_ID))).toBe(false);
  });

  it('after he answered, a later proposed rule reaches him in a new alert; the same list is not asked again', async () => {
    await writeSleepRecords(ctx, { epoch: null, checked: [], alerts: [], agentAlerts: [], heldRules: ['r1'], now: NOW });
    resetRecordsMemo();
    resolve(held(loadFold(ctx).fold)[0]!.id);
    resetRecordsMemo();
    await writeSleepRecords(ctx, { epoch: null, checked: [], alerts: [], agentAlerts: [], heldRules: ['r1'], now: NOW });
    resetRecordsMemo();
    expect(held(loadFold(ctx).fold).filter((r) => r.status === 'open')).toHaveLength(0);
    await writeSleepRecords(ctx, { epoch: null, checked: [], alerts: [], agentAlerts: [], heldRules: ['r1', 'r4'], now: NOW });
    resetRecordsMemo();
    const open = held(loadFold(ctx).fold).filter((r) => r.status === 'open');
    expect(open).toHaveLength(1);
    expect(open[0]!.text).toContain('r1, r4');
  });

  it('an older fixed-id held alert still open is updated in place', async () => {
    writeRecord(ctx, { id: HELD_RULES_ALERT_ID, kind: 'alert', text: 'Rules held: r1', by: 'sleep', alert: { for: 'person:owner' }, source: 'legacy' }, { home, now: NOW });
    resetRecordsMemo();
    await writeSleepRecords(ctx, { epoch: null, checked: [], alerts: [], agentAlerts: [], heldRules: ['r1', 'r2'], now: NOW });
    resetRecordsMemo();
    const open = held(loadFold(ctx).fold).filter((r) => r.status === 'open');
    expect(open.map((r) => r.id)).toEqual([HELD_RULES_ALERT_ID]);
    expect(open[0]!.text).toContain('r1, r2');
  });

  it('a coordinator alert with the same text is one alert while open, with or without git; after he answers, a later occasion is a new one', async () => {
    const text = 'The paywall copy contradicts the pricing decision';
    await writeSleepRecords(ctx, { epoch: null, checked: [], alerts: [text], agentAlerts: [], now: NOW });
    await writeSleepRecords(ctx, { epoch: null, checked: [], alerts: [text], agentAlerts: [], now: NOW });
    resetRecordsMemo();
    const fam = sleepAlertId(text);
    const members = () => [...loadFold(ctx).fold.records.values()].filter((r) => r.id === fam || r.id.startsWith(`${fam}.`));
    expect(members()).toHaveLength(1);
    resolve(fam);
    resetRecordsMemo();
    await writeSleepRecords(ctx, { epoch: null, checked: [], alerts: [text], agentAlerts: [], now: NOW });
    resetRecordsMemo();
    expect(members().map((r) => [r.id, r.status])).toEqual([[fam, 'resolved'], [`${fam}.2`, 'open']]);
  });

  it('"Ready to close" is one open alert updated as the list changes, never one per sleep', async () => {
    await writeSleepRecords(ctx, { epoch: null, checked: [], alerts: ['Ready to close: a-task'], agentAlerts: [], now: NOW });
    await writeSleepRecords(ctx, { epoch: null, checked: [], alerts: ['Ready to close: a-task, b-task'], agentAlerts: [], now: NOW });
    resetRecordsMemo();
    const open = [...loadFold(ctx).fold.records.values()].filter((r) => r.id.startsWith(READY_TO_CLOSE_ALERT_ID) && r.status === 'open');
    expect(open).toHaveLength(1);
    expect(open[0]!.text).toBe('Ready to close: a-task, b-task');
  });

  it('planSleepAlert is pure and the same on every Mac', () => {
    const f = foldRecords([]);
    expect(planSleepAlert(f, HELD_RULES_ALERT_ID, 'x', 'content')).toEqual({ action: 'write', id: `${HELD_RULES_ALERT_ID}:${alertTextHash('x')}` });
    expect(planSleepAlert(f, 'alert:note:abc', 'x', 'generation')).toEqual({ action: 'write', id: 'alert:note:abc' });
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

  it('with this cycle\'s packet, the mark covers exactly the events it listed: a later write and the capped rest stay unreviewed', async () => {
    const epoch = '2026-12-15T11:00:00.000Z';
    const shown = writeRecord(ctx, { kind: 'fact', text: 'The API runs on Fly', by: 'agent', source: 'file:a.md' }, { home, now: new Date('2026-12-15T10:00:00Z') });
    const unlisted = writeRecord(ctx, { kind: 'fact', text: 'The queue is Redis', by: 'agent', source: 'file:b.md' }, { home, now: new Date('2026-12-15T10:05:00Z') });
    const during = writeRecord(ctx, { kind: 'fact', text: 'The cron runs at 3', by: 'agent', source: 'file:c.md' }, { home, now: new Date('2026-12-15T11:30:00Z') });
    resetRecordsMemo();
    const eidOf = (id: string) => loadFold(ctx).fold.events.find((e) => e.id === id && e.ev === 'write')!.eid;
    mkdirSync(join(ctx, 'tmp', 'sleep'), { recursive: true });
    writeFileSync(join(ctx, PACKET_JSON_REL), JSON.stringify({ epoch, records: { commit: null, events: [{ eid: eidOf(shown.id) }], more: 1 } }));
    const lines = await writeSleepRecords(ctx, { epoch, checked: [], alerts: [], agentAlerts: [], now: NOW });
    expect(lines.join('\n')).toContain('the rest stay for the next sleep');
    resetRecordsMemo();
    const mark = loadFold(ctx).fold.events.find((e) => e.ev === 'reviewed') as unknown as { reviewedEids: string[] };
    expect(mark.reviewedEids).toContain(eidOf(shown.id));
    expect(mark.reviewedEids).not.toContain(eidOf(unlisted.id));
    expect(mark.reviewedEids).not.toContain(eidOf(during.id));
  });

  it('a packet from another cycle is not read: the mark cuts at the epoch instead', async () => {
    const epoch = '2026-12-15T11:00:00.000Z';
    const before = writeRecord(ctx, { kind: 'fact', text: 'The API runs on Fly', by: 'agent', source: 'file:a.md' }, { home, now: new Date('2026-12-15T10:00:00Z') });
    const during = writeRecord(ctx, { kind: 'fact', text: 'The cron runs at 3', by: 'agent', source: 'file:c.md' }, { home, now: new Date('2026-12-15T11:30:00Z') });
    mkdirSync(join(ctx, 'tmp', 'sleep'), { recursive: true });
    writeFileSync(join(ctx, PACKET_JSON_REL), JSON.stringify({ epoch: '2026-12-01T00:00:00.000Z', records: { commit: null, events: [], more: 0 } }));
    resetRecordsMemo();
    const eidOf = (id: string) => loadFold(ctx).fold.events.find((e) => e.id === id && e.ev === 'write')!.eid;
    await writeSleepRecords(ctx, { epoch, checked: [], alerts: [], agentAlerts: [], now: NOW });
    resetRecordsMemo();
    const mark = loadFold(ctx).fold.events.find((e) => e.ev === 'reviewed') as unknown as { reviewedEids: string[] };
    expect(mark.reviewedEids).toContain(eidOf(before.id));
    expect(mark.reviewedEids).not.toContain(eidOf(during.id));
  });
});
