/**
 * The sleep model has one source on every screen (end review: two sources; criterion 15, "the
 * screen tells the truth"). Models › Sleep and the classic Settings › Sleep table both read what
 * the coordinator actually runs on (its pin, else the Sleep line) and write the line with the pin
 * cleared, so a pin left by an older screen can never outrank what was just picked. Settings ›
 * Sleep waits for the machine setting before its switch or trigger can write.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applySleepConfigPatch } from '../../src/lib/sleep-settings.js';
import { effectiveSpecialist } from '../../src/lib/setup-config.js';

const DASH = join(import.meta.dirname, '..', '..', 'dashboard', 'src');
const read = (rel: string) => readFileSync(join(DASH, rel), 'utf-8');

describe('the write: the line, with the pin cleared', () => {
  // What `sleepModelPatch('model', 'claude-sonnet-5-5')` sends (dashboard/src/hooks/useConfig.ts).
  const patch = { model: 'claude-sonnet-5-5', specialists: { 'sleep-coordinator': { model: null } } };

  it('a pinned coordinator then runs on the picked model', () => {
    const before = { specialists: { 'sleep-coordinator': { model: 'claude-opus-5-5', effort: 'high' as const } } };
    expect(effectiveSpecialist(before, 'sleep-coordinator')?.model).toBe('claude-opus-5-5');
    const w = applySleepConfigPatch(before, patch);
    expect(w.ok).toBe(true);
    if (!w.ok) return;
    expect(effectiveSpecialist(w.config, 'sleep-coordinator')).toEqual({ model: 'claude-sonnet-5-5', effort: 'high' });
  });

  it('with no pin, the same patch is just the line', () => {
    const w = applySleepConfigPatch({}, patch);
    expect(w.ok).toBe(true);
    if (!w.ok) return;
    expect(w.config.model).toBe('claude-sonnet-5-5');
    expect(effectiveSpecialist(w.config, 'sleep-coordinator')?.model).toBe('claude-sonnet-5-5');
  });
});

describe('every screen reads and writes through the one helper', () => {
  const cfg = read('hooks/useConfig.ts');
  const chip = read('components/settings/window/JobChip.tsx');
  const classic = read('components/settings/SleepSettings.tsx');

  it('the helpers read the effective model and clear the pin on write', () => {
    expect(cfg).toContain('export function sleepModelView(');
    expect(cfg).toMatch(/effectiveSpecialist\(config, SLEEP_AGENT\)/);
    expect(cfg).toContain('export function sleepModelPatch(');
    expect(cfg).toMatch(/specialists: \{ \[SLEEP_AGENT\]: \{ \[field\]: null \} \}/);
  });

  it('Models › Sleep and the classic table both use them; neither writes a pin of its own', () => {
    for (const src of [chip, classic]) {
      expect(src).toContain('sleepModelView(');
      expect(src).toContain('sleepModelPatch(');
      expect(src).not.toMatch(/specialists: \{ \[name\]/);
    }
    expect(chip).not.toContain('HelperChip');
  });

  it('the classic table names the row in words, never the raw agent id', () => {
    expect(classic).not.toContain('aria-label={`${name} model`}');
    expect(classic).toContain("t('shell.sw.models.sleep')");
  });
});

describe('Settings › Sleep waits for the machine setting', () => {
  const classic = read('components/settings/SleepSettings.tsx');
  const i18n = read('context/I18nContext.tsx');

  it('the switch and the trigger are disabled until the setting is read', () => {
    expect(classic).toContain('disabled={!loaded || setAuto.isPending}');
    expect(classic).toContain('disabled={!loaded}');
    expect(classic).toMatch(/const saveTrigger = \(\) => \{\n\s+if \(!loaded\) return;/);
  });

  it('an unreadable setting says why next to the switch, as a warning on a switch that still works (not passive)', () => {
    expect(classic).toContain("hint={auto?.unreadable ? t('settings.sleep.auto_unreadable') : t('settings.sleep.auto_toggle_hint')}");
    expect(classic).toContain("tone={auto?.unreadable ? 'warn' : 'default'}");
    expect(classic).not.toContain('why={auto?.unreadable');
    expect(i18n).toContain("'settings.sleep.auto_unreadable':");
  });

  // Plan hafiza-v2-ayar: the V1 keys are back for the V1 components (dashboard/src/memory-v1/, SleepSettingsV1.tsx);
  // the V2 screens never use them.
  it('no stale copy on the V2 screens: no helper keys, no "Helpers" title, no "Run a consolidation"', () => {
    const settings = read('components/settings/SleepSettings.tsx');
    const v2Body = settings.slice(settings.indexOf('export function SleepSettingsV2'));
    expect(v2Body.length, 'SleepSettingsV2 not found').toBeGreaterThan(0);
    const models = read('components/settings/window/pages/ModelsPage.tsx');
    for (const [name, src] of [['SleepSettingsV2', v2Body], ['ModelsPage', models]] as const) {
      expect(src, name).not.toMatch(/['"`]shell\.sw\.models\.helpers?[.'"`]/);
      expect(src, name).not.toContain('Run a consolidation to fold');
      expect(src, name).not.toMatch(/memoryV1\./);
    }
    expect(i18n).not.toContain("'shell.sw.sleep.model': 'Helpers'");
  });
});
