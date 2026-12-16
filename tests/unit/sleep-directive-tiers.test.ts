import { describe, it, expect } from 'vitest';
import {
  getConsolidationDirective,
  userPromptReminder,
  mustSleepTier,
  MUST_SLEEP_TIER_HEADERS,
} from '../../src/cli/commands/hook.js';
import {
  DEFAULT_SLEEP_THRESHOLDS,
  resolveSleepThresholds,
  SLEEP_COOLDOWN_MS,
  type SleepState,
  type Bookmark,
} from '../../src/lib/sleep-consolidation.js';

/**
 * hafiza-yeni-yon D8, D11: sleep runs on its own, so no directive asks an agent to sleep at any
 * debt. The tier ladder survives only as depth logic (`mustSleepTier`); the session-start line is
 * the one off notice, and only on a machine where background sleep is off. A spawned session
 * hears nothing at all.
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

const critical: Bookmark = {
  id: 'bm-crit', message: 'schema change', salience: 3,
  created_at: new Date().toISOString(), session_id: null, task_slug: null,
};

const OFF = { enabled: false, consentStale: false };
const EM_DASH = '—';

describe('mustSleepTier', () => {
  const t = DEFAULT_SLEEP_THRESHOLDS;
  it.each([
    [59, null],
    [60, 'required'],
    [89, 'required'],
    [90, 'deep'],
    [119, 'deep'],
    [120, 'overdue'],
    [300, 'overdue'],
  ] as const)('debt %i → %s (defaults 60 / 90 / 120)', (debt, tier) => {
    expect(mustSleepTier(debt, t)).toBe(tier);
  });

  it('follows a configured Must Sleep: 40 → deep at 60, overdue at 80', () => {
    const custom = resolveSleepThresholds({ thresholds: { drowsy: 16, sleepy: 27, mustSleep: 40 } });
    expect(mustSleepTier(39, custom)).toBeNull();
    expect(mustSleepTier(40, custom)).toBe('required');
    expect(mustSleepTier(60, custom)).toBe('deep');
    expect(mustSleepTier(80, custom)).toBe('overdue');
  });
});

describe('no directive asks for a sleep (D8, D11)', () => {
  it.each([0, 60, 89, 90, 120, 300])('debt %i with background sleep on: no directive, no reminder', (debt) => {
    expect(getConsolidationDirective(baseState({ debt, bookmarks: [critical] }))).toBeNull();
    expect(userPromptReminder(baseState({ debt, bookmarks: [critical] }))).toBeNull();
  });

  it('with background sleep off: one off line at session start, never a tier header, never per prompt', () => {
    for (const debt of [0, 60, 120]) {
      const d = getConsolidationDirective(baseState({ debt }), undefined, OFF)!;
      expect(d).toMatch(/^Auto-sleep is off on this machine; /);
      expect(d.split('\n')).toHaveLength(1);
      for (const header of Object.values(MUST_SLEEP_TIER_HEADERS)) expect(d).not.toContain(header);
      expect(d).not.toContain('CONSOLIDATION');
      expect(userPromptReminder(baseState({ debt }), undefined, OFF)).toBeNull();
    }
  });

  it('the off line says how long ago the last sleep was', () => {
    const twoDays = baseState({ last_consolidated_at: new Date(Date.now() - 2 * 86_400_000 - 60_000).toISOString() });
    expect(getConsolidationDirective(twoDays, undefined, OFF)).toContain('last sleep 2 days ago');
    expect(getConsolidationDirective(baseState(), undefined, OFF)).toContain('no sleep has run yet');
  });

  it('a configured ladder changes nothing: still no directive while on', () => {
    const custom = resolveSleepThresholds({ thresholds: { drowsy: 16, sleepy: 27, mustSleep: 40 } });
    expect(getConsolidationDirective(baseState({ debt: 60 }), custom)).toBeNull();
    expect(SLEEP_COOLDOWN_MS).toBeGreaterThan(0);
  });

  it('no em dash in any directive or reminder, across the whole debt range and every branch', () => {
    const variants: Array<(debt: number) => SleepState> = [
      (debt) => baseState({ debt }),
      (debt) => baseState({ debt, bookmarks: [critical] }),
      (debt) => baseState({ debt, sessions_since_last_sleep: 20 }),
      (debt) => baseState({ debt, last_consolidated_at: new Date().toISOString() }),
      (debt) => baseState({ debt, sleep_started_at: new Date().toISOString() }),
    ];
    for (let debt = 0; debt <= 300; debt += 5) {
      for (const make of variants) {
        const state = make(debt);
        expect(getConsolidationDirective(state) ?? '').not.toContain(EM_DASH);
        expect(userPromptReminder(state) ?? '').not.toContain(EM_DASH);
      }
    }
    for (const auto of [{ enabled: true, consentStale: false }, { enabled: true, consentStale: true }]) {
      expect(getConsolidationDirective(baseState({ debt: 200 }), undefined, auto) ?? '').not.toContain(EM_DASH);
    }
  });
});

describe('a spawned session is never told to sleep', () => {
  const spawned = { spawned: true };
  it.each([
    ['debt 0', baseState()],
    ['required', baseState({ debt: 60 })],
    ['overdue', baseState({ debt: 250 })],
    ['critical bookmark', baseState({ bookmarks: [critical] })],
    ['sleep in progress', baseState({ debt: 200, sleep_started_at: new Date().toISOString() })],
    ['cooling down', baseState({ debt: 50, last_consolidated_at: new Date().toISOString() })],
    ['rhythm', baseState({ sessions_since_last_sleep: 40 })],
  ])('%s → null from both the directive and the reminder', (_label, state) => {
    expect(getConsolidationDirective(state, undefined, OFF, spawned)).toBeNull();
    expect(userPromptReminder(state, undefined, OFF, spawned)).toBeNull();
  });

  it('even with auto sleep on (its one-line notice is also a sleep line)', () => {
    const on = { enabled: true, consentStale: false };
    expect(getConsolidationDirective(baseState({ debt: 200 }), undefined, on, spawned)).toBeNull();
    expect(userPromptReminder(baseState({ debt: 200 }), undefined, on, spawned)).toBeNull();
  });

  it('a human session (the default origin) with background sleep off still gets the off line', () => {
    expect(getConsolidationDirective(baseState({ debt: 200 }), undefined, OFF)).toContain('Auto-sleep is off on this machine');
  });
});
