import { describe, it, expect } from 'vitest';
import { getConsolidationDirective, userPromptReminder } from '../../src/cli/commands/hook.js';
import {
  inspectSleepCooldown,
  formatCooldownRemaining,
  SLEEP_COOLDOWN_MS,
  DEBT_COOLDOWN_OVERRIDE,
  DEBT_DROWSY,
  DEBT_SLEEPY,
  DEBT_MUST_SLEEP,
  RHYTHM_SESSIONS,
  DEFAULT_SLEEP_THRESHOLDS,
  type SleepState,
  type Bookmark,
} from '../../src/lib/sleep-consolidation.js';
import { shouldStartAutoSleep } from '../../src/lib/auto-sleep.js';
import { DEFAULT_SLEEP_TRIGGER } from '../../src/lib/setup-config.js';

/**
 * Post-consolidation cooldown — the TIME half of the consolidation-cadence fix.
 *
 * Debt thresholds bound how much work one sleep is worth; they cannot bound how
 * close together two sleeps land. Measured over 30 real days of this project,
 * daily accrued debt reaches 185 at its heaviest, so a threshold alone still
 * permits three consolidations stacked into a single busy afternoon — the debt
 * arithmetic is right and the experience ("it asks again half an hour later") is
 * still wrong. These tests pin the floor that stops that.
 */

function baseState(over: Partial<SleepState> = {}): SleepState {
  return {
    debt: 0,
    last_sleep: null,
    last_sleep_summary: null,
    sleep_started_at: null,
    last_consolidated_at: null,
    sessions_since_last_sleep: 0,
    sessions: [],
    bookmarks: [],
    triggers: [],
    knowledge_access: {},
    dashboard_changes: [],
    compaction_log: [],
    recall_mode: 'hybrid',
    consolidation_depth: null,
    pendingMigrationNotices: [],
    ...over,
  };
}

/** A state whose last completed consolidation was `agoMs` ago. */
function consolidatedAgo(agoMs: number, over: Partial<SleepState> = {}): SleepState {
  return baseState({
    last_consolidated_at: new Date(Date.now() - agoMs).toISOString(),
    ...over,
  });
}

function critical(message: string): Bookmark {
  return {
    id: 'bm-crit', message, salience: 3,
    created_at: new Date().toISOString(), session_id: null, task_slug: null,
  };
}

const NOW = Date.parse('2026-07-29T12:00:00.000Z');
const stampAgo = (ms: number) => new Date(NOW - ms).toISOString();

describe('inspectSleepCooldown', () => {
  it('is inactive when no cycle has ever completed', () => {
    expect(inspectSleepCooldown({ last_consolidated_at: null }, NOW, 999))
      .toEqual({ active: false, remainingMs: 0, overridden: false });
  });

  it('is inactive on an unparseable stamp — a bad timestamp can only ever un-silence', () => {
    expect(inspectSleepCooldown({ last_consolidated_at: 'not-a-date' }, NOW, 999).active).toBe(false);
  });

  it('is inactive on a FUTURE stamp (clock skew / hand-edited state)', () => {
    const future = new Date(NOW + 60 * 60 * 1000).toISOString();
    expect(inspectSleepCooldown({ last_consolidated_at: future }, NOW, 999).active).toBe(false);
  });

  it('is active inside the window and reports the remaining time', () => {
    const elapsed = SLEEP_COOLDOWN_MS / 3;
    const c = inspectSleepCooldown({ last_consolidated_at: stampAgo(elapsed) }, NOW, DEBT_MUST_SLEEP);
    expect(c.active).toBe(true);
    expect(c.overridden).toBe(false);
    expect(c.remainingMs).toBe(SLEEP_COOLDOWN_MS - elapsed);
  });

  it('expires EXACTLY at the window boundary, not a millisecond later', () => {
    // Debt held below DEBT_COOLDOWN_OVERRIDE so this measures the BOUNDARY and
    // not the override path.
    const debt = DEBT_MUST_SLEEP;
    expect(debt).toBeLessThan(DEBT_COOLDOWN_OVERRIDE);
    expect(inspectSleepCooldown({ last_consolidated_at: stampAgo(SLEEP_COOLDOWN_MS - 1) }, NOW, debt).active).toBe(true);
    expect(inspectSleepCooldown({ last_consolidated_at: stampAgo(SLEEP_COOLDOWN_MS) }, NOW, debt).active).toBe(false);
  });

  it('is overridden by extreme debt — a huge burst is never held for the full window', () => {
    const stamp = stampAgo(SLEEP_COOLDOWN_MS / 2);
    expect(inspectSleepCooldown({ last_consolidated_at: stamp }, NOW, DEBT_COOLDOWN_OVERRIDE - 1).active).toBe(true);

    const over = inspectSleepCooldown({ last_consolidated_at: stamp }, NOW, DEBT_COOLDOWN_OVERRIDE);
    expect(over.active).toBe(false);
    expect(over.overridden).toBe(true);
  });

  it('sets the override threshold above Must Sleep so it is an escape hatch, not the normal path', () => {
    expect(DEBT_COOLDOWN_OVERRIDE).toBeGreaterThan(DEBT_MUST_SLEEP);
  });
});

describe('formatCooldownRemaining', () => {
  it('renders hours and minutes, and never rounds a live window down to "0m"', () => {
    expect(formatCooldownRemaining(2 * 60 * 60 * 1000 + 5 * 60 * 1000)).toBe('2h 5m');
    expect(formatCooldownRemaining(18 * 60 * 1000)).toBe('18m');
    expect(formatCooldownRemaining(1)).toBe('1m');
  });
});

/**
 * hafiza-yeni-yon D8: no directive asks for a sleep, so the cooldown no longer quiets a nag; it
 * holds the BACKGROUND RUNNER instead (`shouldStartAutoSleep`): inside the window a score at the
 * trigger waits, twice the trigger goes through, and a held lock still wins.
 */
describe('the cooldown holds the background runner', () => {
  const HALFWAY = SLEEP_COOLDOWN_MS / 2;
  const decide = (state: SleepState, score: number) => shouldStartAutoSleep({
    contextRoot: '/nonexistent/_dream_context', state, local: null,
    thresholds: DEFAULT_SLEEP_THRESHOLDS, nowMs: Date.now(), score,
  });

  it('does NOT start another sleep right after one completed', () => {
    expect(decide(consolidatedAgo(HALFWAY), DEFAULT_SLEEP_TRIGGER)).toMatchObject({ start: false, reason: 'cooldown' });
  });

  it('starts normally once the window expires', () => {
    expect(decide(consolidatedAgo(SLEEP_COOLDOWN_MS + 1000), DEFAULT_SLEEP_TRIGGER)).toMatchObject({ start: true });
  });

  it('lets twice the trigger through even inside the window', () => {
    expect(decide(consolidatedAgo(HALFWAY), 2 * DEFAULT_SLEEP_TRIGGER)).toMatchObject({ start: true });
  });

  it('behaves as before for a brain that has never consolidated', () => {
    expect(decide(baseState({ last_consolidated_at: null }), DEFAULT_SLEEP_TRIGGER)).toMatchObject({ start: true });
  });

  it('an in-progress lock still wins over the cooldown override (no duplicate sleep)', () => {
    const state = consolidatedAgo(HALFWAY, { sleep_started_at: new Date().toISOString() });
    expect(decide(state, 2 * DEFAULT_SLEEP_TRIGGER)).toMatchObject({ start: false, reason: 'sleep-in-progress' });
  });

  it('and no directive speaks inside or outside the window, not even for a salience-3 bookmark', () => {
    for (const state of [
      consolidatedAgo(HALFWAY, { debt: DEBT_MUST_SLEEP }),
      consolidatedAgo(SLEEP_COOLDOWN_MS + 1000, { debt: DEBT_MUST_SLEEP }),
      consolidatedAgo(HALFWAY, { debt: 0, bookmarks: [critical('ship the migration before release')] }),
      consolidatedAgo(HALFWAY, { debt: DEBT_COOLDOWN_OVERRIDE }),
      consolidatedAgo(HALFWAY, { debt: 1, sessions_since_last_sleep: RHYTHM_SESSIONS }),
    ]) {
      expect(getConsolidationDirective(state)).toBeNull();
      expect(userPromptReminder(state)).toBeNull();
    }
  });
});

describe('daily consolidation ceiling', () => {
  // Measured over 30 real days of this project under the weighted scorer.
  const DAILY_DEBT = { median: 42, p75: 107, p90: 168, busiest: 185 } as const;

  it('caps the busiest measured day at 3 required consolidations', () => {
    expect(Math.floor(DAILY_DEBT.busiest / DEBT_MUST_SLEEP)).toBe(3);
  });

  it('asks for at most 2 on a p90 day and 1 on a p75 day', () => {
    expect(Math.floor(DAILY_DEBT.p90 / DEBT_MUST_SLEEP)).toBe(2);
    expect(Math.floor(DAILY_DEBT.p75 / DEBT_MUST_SLEEP)).toBe(1);
  });

  it('a median day stays under Must Sleep, and no line asks for a sleep either way', () => {
    expect(DAILY_DEBT.median).toBeLessThan(DEBT_MUST_SLEEP);
    expect(DAILY_DEBT.median).toBeGreaterThanOrEqual(DEBT_SLEEPY);
    expect(getConsolidationDirective(baseState({ debt: DAILY_DEBT.median }))).toBeNull();
  });

  it('the cooldown alone bounds a 24h day to at most 8 windows — the threshold is the tighter limit', () => {
    // Belt and braces: even if debt accrued arbitrarily fast, the time floor
    // caps the count. The two mechanisms agree on the ceiling rather than one
    // silently overriding the other.
    const windowsPerDay = Math.floor((24 * 60 * 60 * 1000) / SLEEP_COOLDOWN_MS);
    expect(windowsPerDay).toBeLessThanOrEqual(8);
    expect(Math.floor(DAILY_DEBT.busiest / DEBT_MUST_SLEEP)).toBeLessThan(windowsPerDay);
  });
});
