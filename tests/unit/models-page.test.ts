/**
 * Settings screens (plan hafiza-yeni-yon D20; criterion 15, screens): Models has ONE Sleep row,
 * "The one agent that tidies memory in the background.", and no helpers group; an old per-helper
 * override maps onto that row (the strongest model and effort win); Settings › Sleep is on by
 * default with one number, "Sleep when the score reaches" (default 100), and no ladder editor or
 * stale-consent banner; the header bar and the Sleep page level the score on the server's bands.
 *
 * These are the V2 screens. A memory V1 project (plan hafiza-v2-ayar) sees 8a99127b4's screens,
 * kept beside them under dashboard/src/memory-v1/ and SleepSettingsV1.tsx; those are pinned in
 * tests/unit/memory-v1-dashboard/.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSetupConfig, mergedHelperOverride, sleepModelStrength } from '../../src/lib/setup-config.js';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';
import { scoreBands, getSleepLevelKey } from '../../dashboard/src/hooks/sleepLevels';
import { sleepBands } from '../../src/lib/auto-sleep.js';

const DASH = join(import.meta.dirname, '..', '..', 'dashboard', 'src');
const read = (rel: string) => readFileSync(join(DASH, rel), 'utf-8');

describe('Settings › Models: one Sleep row', () => {
  const page = read('components/settings/window/pages/ModelsPage.tsx');
  const i18n = read('context/I18nContext.tsx');

  it('draws the Sleep job row and no helpers group', () => {
    expect(page).toMatch(/\{ job: 'sleep', key: 'sleep'/);
    expect(page).not.toContain('HELPER_KEY');
    expect(page).not.toContain('HelperChip');
    expect(page).not.toContain("t('shell.sw.models.helpers')");
    // The V1 helpers group lives in memory-v1/ and is drawn only for a V1 project.
    expect(page).toContain('{memory === 1 && <SleepHelpersV1 />}');
  });

  it('the row says what the one sleep agent does', () => {
    expect(i18n).toContain("'shell.sw.models.sleep.h': 'The one agent that tidies memory in the background.',");
  });

  it('the dashboard roster mirror is the one coordinator', () => {
    const cfg = read('hooks/useConfig.ts');
    const body = cfg.slice(cfg.indexOf('export const SLEEP_SPECIALISTS = ['), cfg.indexOf('] as const;', cfg.indexOf('export const SLEEP_SPECIALISTS = [')));
    expect([...body.matchAll(/'([^']+)'/g)].map((m) => m[1])).toEqual(['sleep-coordinator']);
  });
});

describe('an old per-helper override maps onto the Sleep row (strongest wins)', () => {
  let project = '';
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'dc-models-'));
    mkdirSync(join(project, '_dream_context', 'state'), { recursive: true });
    // The mapping is V2's (a V1 project keeps its helper entries, 8a99127b4's config).
    mkdirSync(join(project, '_dream_context', 'core'), { recursive: true });
    writeMemoryV2Mark(join(project, '_dream_context'), { by: 'test' });
  });
  afterEach(() => rmSync(project, { recursive: true, force: true }));
  const writeSleep = (sleep: unknown) =>
    writeFileSync(join(project, '_dream_context', 'state', '.config.json'), JSON.stringify({ platforms: [], setupVersion: '1.0.0', sleep }));

  it('ranks opus over sonnet over haiku', () => {
    expect(sleepModelStrength('claude-opus-5')).toBeGreaterThan(sleepModelStrength('claude-sonnet-5'));
    expect(sleepModelStrength('claude-sonnet-5')).toBeGreaterThan(sleepModelStrength('claude-haiku-5'));
  });

  it('the strongest helper model and effort become the line', () => {
    expect(mergedHelperOverride({
      'sleep-state': { model: 'claude-sonnet-5', effort: 'low' },
      'sleep-tasks': { model: 'claude-opus-5', effort: 'medium' },
      'sleep-learn': { effort: 'high' },
    })).toEqual({ model: 'claude-opus-5', effort: 'high' });
  });

  it('read through the config: the line takes them and the helper entries are dropped', () => {
    writeSleep({ specialists: { 'sleep-state': { model: 'claude-sonnet-5' }, 'sleep-product': { model: 'claude-opus-5', effort: 'medium' } } });
    const s = readSetupConfig(project)?.sleep;
    expect(s).toMatchObject({ model: 'claude-opus-5', effort: 'medium' });
    expect(s?.specialists).toBeUndefined();
  });

  it('a line already set keeps its own choice', () => {
    writeSleep({ model: 'claude-sonnet-5', specialists: { 'sleep-tasks': { model: 'claude-opus-5' } } });
    expect(readSetupConfig(project)?.sleep?.model).toBe('claude-sonnet-5');
  });
});

describe('Settings › Sleep: on by default, one number', () => {
  const settings = read('components/settings/SleepSettings.tsx');
  const auto = read('hooks/useAutoSleep.ts');
  const i18n = read('context/I18nContext.tsx');

  it('the toggle reads on when nothing is set, and the trigger is a number field defaulting to 100', () => {
    expect(settings).toContain('const enabled = auto?.enabled ?? true;');
    expect(settings).toContain('const trigger = auto?.trigger ?? DEFAULT_SLEEP_TRIGGER;');
    expect(settings).toMatch(/type="number"[\s\S]*aria-label=\{t\('settings\.sleep\.auto_trigger'\)\}/);
    expect(auto).toContain('export const DEFAULT_SLEEP_TRIGGER = 100;');
    expect(i18n).toContain("'settings.sleep.auto_trigger': 'Sleep when the score reaches',");
  });

  it('the ladder editor and the stale-consent banner are gone', () => {
    expect(settings).not.toContain('settings.sleep.thresholds');
    expect(settings).not.toContain('ladderViolation');
    expect(settings).not.toContain('consentStale');
    expect(settings).not.toContain('auto_stale');
  });
});

describe('the bar and the Sleep page level the score on the trigger\'s bands', () => {
  it('the dashboard bands mirror the server\'s', () => {
    for (const t of [1, 3, 50, 100, 137, 1000]) expect(scoreBands(t)).toEqual(sleepBands(t));
  });

  it('40%, 67% and 100% of the trigger', () => {
    const b = scoreBands(100);
    expect(getSleepLevelKey(39, b)).toBe('alert');
    expect(getSleepLevelKey(40, b)).toBe('drowsy');
    expect(getSleepLevelKey(67, b)).toBe('sleepy');
    expect(getSleepLevelKey(100, b)).toBe('must_sleep');
  });

  it('the header label reads Score', () => {
    expect(read('context/I18nContext.tsx')).toContain("'sleep.debt': 'Score',");
  });
});
