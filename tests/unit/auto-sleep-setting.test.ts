/**
 * The machine-local background-sleep setting (plan hafiza-yeni-yon D8, D20; criterion 9): missing is
 * ON at the default trigger 100, unreadable is OFF, `enabled:false` in any shape is OFF, an old level
 * name becomes its number, and every off writer writes `{enabled:false}`, including off with no block.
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
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  readBrainLocal, writeBrainLocal, resolveAutoSleep, parseAutoSleepBlock, autoSleepOffBlock, triggerNumber,
  DEFAULT_SLEEP_TRIGGER,
} from '../../src/lib/setup-config.js';
import { readAutoSleepNagState, getConsolidationDirective, userPromptReminder, autoSleepOffLine } from '../../src/lib/sleep-directives.js';
import type { SleepState } from '../../src/lib/sleep-consolidation.js';

let project = '';
const localFile = () => join(project, '_dream_context', 'state', '.brain-local.json');

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'dc-autoset-'));
  mkdirSync(join(project, '_dream_context', 'state'), { recursive: true });
  markMemoryV2(join(project, '_dream_context'));
});
afterEach(() => rmSync(project, { recursive: true, force: true }));

function state(over: Partial<SleepState> = {}): SleepState {
  return {
    debt: 0, last_sleep: null, last_sleep_summary: null, sleep_started_at: null, last_consolidated_at: null,
    sessions_since_last_sleep: 0, sessions: [], bookmarks: [], triggers: [], knowledge_access: {},
    dashboard_changes: [], compaction_log: [], recall_mode: 'haiku', consolidation_depth: null,
    pendingMigrationNotices: [], cycle_tasks_filed: [], ...over,
  } as SleepState;
}

describe('reading the setting', () => {
  it('no file and no block both mean ON at 100', () => {
    expect(DEFAULT_SLEEP_TRIGGER).toBe(100);
    expect(resolveAutoSleep(readBrainLocal(project))).toEqual({ enabled: true, trigger: 100, explicit: false });
    writeFileSync(localFile(), JSON.stringify({ codeRepoPath: '/x' }));
    expect(resolveAutoSleep(readBrainLocal(project))).toMatchObject({ enabled: true, trigger: 100 });
  });

  it('a file that cannot be parsed is OFF, never a silent yes', () => {
    writeFileSync(localFile(), '{ not json');
    const local = readBrainLocal(project);
    expect(local.autoSleep?.unreadable).toBe(true);
    expect(resolveAutoSleep(local).enabled).toBe(false);
  });

  it.each([
    [{ enabled: false }],
    [{ enabled: false, trigger: 'must-sleep', approvedFingerprint: 'abc' }],
    [{ enabled: false, trigger: 'nonsense' }],
    [{ enabled: false, trigger: 40 }],
  ])('enabled:false in any shape is OFF (%j)', (block) => {
    expect(parseAutoSleepBlock(block).enabled).toBe(false);
  });

  it.each([
    ['must-sleep', 100],
    ['sleepy', 67],
    [150, 150],
    ['120', 120],
  ])('an on block with trigger %j reads as %i', (trigger, n) => {
    expect(parseAutoSleepBlock({ enabled: true, trigger })).toMatchObject({ enabled: true, trigger: n });
  });

  it('an on block from an older release (approval fields) stays on: there is no consent step', () => {
    expect(parseAutoSleepBlock({ enabled: true, trigger: 'must-sleep', approvedAt: 'x', approvedFingerprint: 'stale' }))
      .toMatchObject({ enabled: true, trigger: 100 });
  });

  it.each([
    [{ enabled: true, trigger: 'soon' }],
    [{ enabled: true, trigger: 0 }],
    [{ enabled: 'yes' }],
    ['on'],
    [[true]],
  ])('a present block it cannot read is OFF (%j)', (block) => {
    expect(parseAutoSleepBlock(block)).toMatchObject({ enabled: false, unreadable: true });
  });

  it('trigger numbers are whole 1..1000', () => {
    expect(triggerNumber(1)).toBe(1);
    expect(triggerNumber(1000)).toBe(1000);
    expect(triggerNumber(1001)).toBeNull();
    expect(triggerNumber(2.5)).toBeNull();
  });
});

describe('writing it off', () => {
  it('off with NO block writes {enabled:false}, because no block reads as on', () => {
    const local = readBrainLocal(project);
    expect(local.autoSleep).toBeUndefined();
    writeBrainLocal(project, { ...local, autoSleep: autoSleepOffBlock(local) });
    const raw = JSON.parse(readFileSync(localFile(), 'utf-8'));
    expect(raw.autoSleep).toEqual({ enabled: false, trigger: 100 });
    expect(resolveAutoSleep(readBrainLocal(project)).enabled).toBe(false);
  });

  it('off keeps the chosen trigger for when it is turned back on', () => {
    writeBrainLocal(project, { autoSleep: { enabled: true, trigger: 140 } });
    const local = readBrainLocal(project);
    writeBrainLocal(project, { ...local, autoSleep: autoSleepOffBlock(local) });
    expect(readBrainLocal(project).autoSleep).toEqual({ enabled: false, trigger: 140 });
  });

  it('an unreadable mark is never stored: the block is written as off', () => {
    writeFileSync(localFile(), '{ not json');
    writeBrainLocal(project, { codeRepoPath: '/repo' });
    const raw = JSON.parse(readFileSync(localFile(), 'utf-8'));
    expect(raw.autoSleep).toEqual({ enabled: false, trigger: 100 });
    expect(raw.codeRepoPath).toBe('/repo');
  });
});

describe('what the hooks say (D8: no offer, no demand)', () => {
  const ctx = () => join(project, '_dream_context');

  it('on (the default): no directive and no prompt reminder at any debt', () => {
    const nag = readAutoSleepNagState(ctx());
    expect(nag.enabled).toBe(true);
    expect(getConsolidationDirective(state({ debt: 500 }), undefined, nag)).toBeNull();
    expect(userPromptReminder(state({ debt: 500 }), undefined, nag)).toBeNull();
  });

  it('off: one line saying so, with the days since the last sleep', () => {
    writeBrainLocal(project, { autoSleep: { enabled: false, trigger: 100 } });
    const nag = readAutoSleepNagState(ctx());
    expect(nag.enabled).toBe(false);
    const now = Date.parse('2026-12-15T12:00:00Z');
    const line = autoSleepOffLine(state({ last_consolidated_at: '2026-12-12T12:00:00Z' }), now);
    expect(line).toBe('Auto-sleep is off on this machine; last sleep 3 days ago.');
    expect(getConsolidationDirective(state(), undefined, nag)).toContain('Auto-sleep is off on this machine');
    expect(getConsolidationDirective(state(), undefined, nag, { spawned: true })).toBeNull();
  });
});
