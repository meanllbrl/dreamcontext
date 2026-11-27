import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  dropResumeRecord, listResumeRecords, readResumeRecord, RECORD_STALE_MS, registerResumePane, remindResumePane,
  resumeRecordDir, saveResumeRecord, WAKE_RETRY_MS, wakeStep, type ResumeRecord,
} from '../../src/lib/resume-record.js';
import { RESUME_GRACE_MS } from '../../src/lib/resume-at-reset.js';
import { sweepResumeRecords } from '../../src/server/resume-waker.js';

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'resume-record-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

const T = 10_000_000_000;
const rec = (over: Partial<ResumeRecord> = {}): Omit<ResumeRecord, 'v'> => ({
  session: 'sess-1', contextRoot: '/p/_dream_context', kind: 'child', superKey: null,
  until: T, tool: 'claude', accountId: null, armedAt: T - 3_600_000, ...over,
});

describe('resume record on disk', () => {
  it('saves, reads, lists and drops one record per conversation', () => {
    expect(saveResumeRecord(rec(), home)).toBe(true);
    expect(readResumeRecord('sess-1', home)?.until).toBe(T);
    saveResumeRecord(rec({ until: T + 5 }), home);
    expect(listResumeRecords(home)).toHaveLength(1);
    expect(readResumeRecord('sess-1', home)?.until).toBe(T + 5);
    dropResumeRecord('sess-1', home);
    expect(readResumeRecord('sess-1', home)).toBeNull();
    expect(listResumeRecords(home)).toEqual([]);
  });
  it('refuses an unsafe session id and skips a damaged or linked file', () => {
    expect(saveResumeRecord(rec({ session: '../x' }), home)).toBe(false);
    mkdirSync(resumeRecordDir(home), { recursive: true });
    writeFileSync(join(resumeRecordDir(home), 'bad.json'), '{nope');
    const outside = join(home, 'outside.json');
    writeFileSync(outside, JSON.stringify({ v: 1, ...rec({ session: 'evil' }) }));
    symlinkSync(outside, join(resumeRecordDir(home), 'link.json'));
    expect(listResumeRecords(home)).toEqual([]);
  });
});

describe('wakeStep', () => {
  it('waits for the reset plus the grace', () => {
    expect(wakeStep({ until: T }, T + RESUME_GRACE_MS - 1, false)).toBe('wait');
    expect(wakeStep({ until: T }, T + RESUME_GRACE_MS, false)).toBe('wake');
  });
  it('a live pane owns it; one well past the reset is reminded', () => {
    expect(wakeStep({ until: T }, T + RESUME_GRACE_MS, true)).toBe('pane');
    expect(wakeStep({ until: T }, T + RESUME_GRACE_MS + WAKE_RETRY_MS, true)).toBe('remind');
  });
  it('a start already made is not repeated before the retry', () => {
    const now = T + RESUME_GRACE_MS + 1;
    expect(wakeStep({ until: T, wokenAt: now - 1_000 }, now, false)).toBe('wait');
    expect(wakeStep({ until: T, wokenAt: now - WAKE_RETRY_MS }, now, false)).toBe('wake');
  });
  it('a reset long gone is dropped', () => {
    expect(wakeStep({ until: T }, T + RECORD_STALE_MS + 1, false)).toBe('drop');
  });
});

describe('the waker (after a restart, a weekly wall, a reaped process)', () => {
  const due = T + RESUME_GRACE_MS + 1;
  it('starts a due conversation no process holds, once, and never writes a turn', async () => {
    saveResumeRecord(rec({ until: T + 6 * 86_400_000 }), home); // a weekly wall, six days out
    saveResumeRecord(rec({ session: 'sup-1', kind: 'super' }), home);
    saveResumeRecord(rec({ session: 'kid-2' }), home);
    const supers: string[] = [];
    const kids: string[] = [];
    const deps = {
      home, now: () => due, live: () => false,
      wakeSuper: async (r: ResumeRecord) => { supers.push(r.session); return 'ok' as const; },
      wakeChild: async (r: ResumeRecord) => { kids.push(r.session); return 'ok' as const; },
    };
    await sweepResumeRecords(deps);
    expect(supers).toEqual(['sup-1']);
    expect(kids.sort()).toEqual(['kid-2']);
    // The record stays (the pane drops it with its continue) and is marked: the next sweep waits.
    expect(readResumeRecord('sup-1', home)?.wokenAt).toBe(due);
    await sweepResumeRecords({ ...deps, now: () => due + 60_000 });
    expect(supers).toEqual(['sup-1']);
    // Six days later the weekly one is due and woken.
    await sweepResumeRecords({ ...deps, now: () => T + 6 * 86_400_000 + RESUME_GRACE_MS + 1, live: (s: string) => s !== 'sess-1' });
    expect(kids).toContain('sess-1');
  });
  it('drops what may never be woken; retries what may later', async () => {
    saveResumeRecord(rec({ session: 'ended' }), home);
    saveResumeRecord(rec({ session: 'capped' }), home);
    await sweepResumeRecords({
      home, now: () => due, live: () => false,
      wakeChild: async (r: ResumeRecord) => (r.session === 'ended' ? 'drop' : 'retry'),
    });
    expect(readResumeRecord('ended', home)).toBeNull();
    expect(readResumeRecord('capped', home)?.wokenAt).toBe(due);
  });
  it('leaves a live pane alone, and reminds one long overdue', async () => {
    saveResumeRecord(rec(), home);
    const reminded: string[] = [];
    let woke = 0;
    const base = { home, live: () => true, remind: (s: string) => { reminded.push(s); return true; }, wakeChild: async () => { woke += 1; return 'ok' as const; } };
    await sweepResumeRecords({ ...base, now: () => due });
    expect(reminded).toEqual([]);
    await sweepResumeRecords({ ...base, now: () => T + RESUME_GRACE_MS + WAKE_RETRY_MS });
    expect(reminded).toEqual(['sess-1']);
    expect(woke).toBe(0);
  });
  it('a pane registers to be reminded and unregisters', () => {
    let n = 0;
    const off = registerResumePane('p-1', () => { n += 1; });
    expect(remindResumePane('p-1')).toBe(true);
    off();
    expect(remindResumePane('p-1')).toBe(false);
    expect(n).toBe(1);
  });
});
