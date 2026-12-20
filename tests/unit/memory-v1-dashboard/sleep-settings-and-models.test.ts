/**
 * Plan hafiza-v2-ayar, lane C: Settings › Sleep, Models › Defaults, the header tracker and the
 * Sleep page on both memories. A V1 project sees 8a99127b4's screens (the debt ladder, the level
 * trigger, four specialist rows, "Debt"); a V2 project the current ones. These components need a
 * query client and many hooks, so the pick and the V1 copies are pinned by source, the way
 * settings-models-page.test.ts pins the Models page; the hooks' pure parts are imported.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, 'dashboard', 'src', rel), 'utf-8');

/** 8a99127b4's copy of a file, or null when this checkout has no such history (a shallow clone). */
function atV1(rel: string): string | null {
  try {
    return execFileSync('git', ['-C', ROOT, 'show', `8a99127b4:dashboard/src/${rel}`], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}
const haveHistory = atV1('components/settings/SleepSettings.tsx') !== null;

const settings = read('components/settings/SleepSettings.tsx');
const settingsV1 = read('components/settings/SleepSettingsV1.tsx');
const cssV1 = read('components/settings/SleepSettingsV1.css');
const jobs = read('components/settings/window/JobChip.tsx');
const jobsV1 = read('memory-v1/JobChipV1.tsx');
const page = read('components/settings/window/pages/ModelsPage.tsx');
const helpersV1 = read('memory-v1/ModelsHelpersV1.tsx');
const tracker = read('components/layout/SleepDebtTracker.tsx');
const sleepPage = read('pages/SleepPage.tsx');
const version = read('memory-v1/version.ts');

describe('the version pick', () => {
  it('counts the project as V1 until GET /api/memory/version says 2', () => {
    expect(version).toContain("return useMemoryVersion().data?.version === 2 ? 2 : 1;");
  });

  it('Settings › Sleep shows the V1 screen on V1 and the current one on V2', () => {
    expect(settings).toContain('return useMemoryVersionNumber() === 2 ? <SleepSettingsV2 modelRow={modelRow} /> : <SleepSettingsV1 modelRow={modelRow} />;');
    expect(settings).toContain('export function SleepSettingsV2(');
    // The V2 body is the current one: the score trigger, no ladder.
    expect(settings).toContain('const trigger = auto?.trigger ?? DEFAULT_SLEEP_TRIGGER;');
    expect(settings).not.toContain('settings.sleep.thresholds');
  });

  it('the Sleep job chip shows the V1 Sleep line on V1', () => {
    expect(jobs).toContain('return useMemoryVersionNumber() === 2 ? <SleepChip /> : <SleepChipV1 />;');
    expect(jobs).toContain('const cur = sleepModelView(config?.sleep);');
  });

  it('Models › Defaults draws the four helper rows on V1 only, with the V1 hint and search words', () => {
    expect(page).toContain('{memory === 1 && <SleepHelpersV1 />}');
    expect(page).toContain("hint={t(memoryKey(`shell.sw.models.${j.key}.h`, memory))}");
    expect(page).toContain("keywords={j.job === 'sleep' && memory === 1 ? SLEEP_JOB_KEYWORDS_V1 : j.kw}");
    expect(helpersV1).toContain("export const SLEEP_JOB_KEYWORDS_V1 = 'sleep line specialist helper model effort';");
  });

  it('the tracker and the Sleep page say "Debt" on V1 (memoryKey) and keep V1\'s provisional slice', () => {
    for (const src of [tracker, sleepPage]) {
      expect(src).toContain('const memory = useMemoryVersionNumber();');
      expect(src).toContain('const t = (key: string) => tPlain(memoryKey(key, memory));');
    }
    expect(sleepPage).toMatch(/const provisional = memory === 2\n\s+\? \(sleep\.score === undefined \? sleep\.provisional_debt \?\? 0 : 0\)\n\s+: sleep\.provisional_debt \?\? 0;/);
  });
});

describe('the V1 copies are 8a99127b4\'s, renamed only', () => {
  it('SleepSettingsV1.tsx: the ladder, the level trigger, the consent banner, four specialist selects', () => {
    expect(settingsV1).toContain('export function SleepSettingsV1(');
    expect(settingsV1).toContain("import './SleepSettingsV1.css';");
    expect(settingsV1).toContain("t('settings.sleep.thresholds')");
    expect(settingsV1).toContain('<option value="must-sleep">{t(\'settings.sleep.trigger.must\')}</option>');
    expect(settingsV1).toContain("t('settings.sleep.auto_stale')");
    expect(settingsV1).toContain('aria-label={`${name} model`}');
    // Imports point at the V1 names; the V1 texts come through useI18nV1.
    expect(settingsV1).toContain("import { useI18nV1 as useI18n } from '../../memory-v1/version';");
    expect(settingsV1).toContain('SLEEP_SPECIALISTS_V1 as SLEEP_SPECIALISTS,');
    expect(settingsV1).toContain('useAutoSleepV1 as useAutoSleep, useSetAutoSleepV1 as useSetAutoSleep');
    expect(cssV1).toContain('.sleep-thresholds {');
    expect(cssV1).toContain('.sleep-actions {');
  });

  it.skipIf(!haveHistory)('SleepSettingsV1.tsx equals 8a99127b4 once the renames are undone', () => {
    const undone = settingsV1
      .replace(/\/\*\n \* Memory V1 \(plan hafiza-v2-ayar, lane C\)[\s\S]*?\*\/\n\n/, '')
      .replace("import { useI18nV1 as useI18n } from '../../memory-v1/version';", "import { useI18n } from '../../context/I18nContext';")
      .replace('SLEEP_SPECIALISTS_V1 as SLEEP_SPECIALISTS,', 'SLEEP_SPECIALISTS,')
      .replace('type SleepSpecialistV1 as SleepSpecialist,', 'type SleepSpecialist,')
      .replace(
        "import {\n  useAutoSleepV1 as useAutoSleep, useSetAutoSleepV1 as useSetAutoSleep, useCancelAutoSleep, type AutoSleepTriggerV1 as AutoSleepTrigger,\n} from '../../hooks/useAutoSleep';",
        "import { useAutoSleep, useSetAutoSleep, useCancelAutoSleep, type AutoSleepTrigger } from '../../hooks/useAutoSleep';",
      )
      .replace("import './SleepSettingsV1.css';", "import './SleepSettings.css';")
      .replace('export function SleepSettingsV1(', 'export function SleepSettings(');
    expect(undone).toBe(atV1('components/settings/SleepSettings.tsx'));
  });

  it.skipIf(!haveHistory)('SleepSettingsV1.css equals 8a99127b4 apart from its header note', () => {
    const undone = cssV1.replace(
      "/* Memory V1 copy of 8a99127b4's SleepSettings.css (plan hafiza-v2-ayar).\n   Settings › Sleep — see SleepSettingsV1.tsx.",
      '/* Settings › Sleep — see SleepSettings.tsx.',
    );
    expect(undone).toBe(atV1('components/settings/SleepSettings.css'));
  });

  it.skipIf(!haveHistory)('SleepFlowSectionV1.tsx equals 8a99127b4 once the renames are undone', () => {
    const v1 = read('memory-v1/SleepFlowSectionV1.tsx');
    const undone = v1
      .replace(/\n\/\*\n \* Memory V1 \(plan hafiza-v2-ayar, lane C\)[\s\S]*?\*\/\n/, '')
      .replace("from '../components/about/FlowDiagram'", "from './FlowDiagram'")
      .replace("from '../hooks/useSleep'", "from '../../hooks/useSleep'")
      .replace("import { SLEEP_FLOW_SPEC_V1 as SLEEP_FLOW_SPEC } from '../components/about/flow-specs';", "import { SLEEP_FLOW_SPEC } from './flow-specs';")
      .replace("import '../components/about/SleepFlowSection.css';", "import './SleepFlowSection.css';")
      .replace('export function SleepFlowSectionV1(', 'export function SleepFlowSection(');
    expect(undone).toBe(atV1('components/about/SleepFlowSection.tsx'));
  });

  it.skipIf(!haveHistory)('the V1 Sleep line and helper chips are 8a99127b4\'s bodies', () => {
    const old = atV1('components/settings/window/JobChip.tsx')!;
    const body = (src: string, from: string, to: string) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));
    const oldSleep = body(old, 'function SleepChip() {', '\n}\n');
    const oldHelper = body(old, 'export function HelperChip(', '\n}\n');
    expect(body(jobsV1, 'export function SleepChipV1() {', '\n}\n').replace('export function SleepChipV1() {', 'function SleepChip() {')).toBe(oldSleep);
    expect(body(jobsV1, 'export function HelperChip(', '\n}\n')).toBe(oldHelper);
  });

  it.skipIf(!haveHistory)('the V1 helper rows are 8a99127b4\'s group', () => {
    const old = atV1('components/settings/window/pages/ModelsPage.tsx')!;
    const group = (src: string) => src.slice(src.indexOf('<SettingGroup tab="defaults" title='), src.indexOf('</SettingGroup>', src.indexOf('<SettingGroup tab="defaults" title=')));
    const dedent = (s: string) => s.split('\n').map((l) => l.trim()).join('\n');
    expect(dedent(group(helpersV1))).toBe(dedent(group(old)));
  });

  it('the helper chip writes the helper\'s own pin and ↺ clears it (V1 behaviour)', () => {
    expect(jobsV1).toContain('void save.save(() => update.mutateAsync({ sleep: { specialists: { [name]: patch } } }));');
    expect(jobsV1).toContain('inherited={!pinned}');
    expect(jobsV1).toContain('void save.save(() => update.mutateAsync({ sleep: patch }));');
  });
});

describe('the hooks keep both shapes', () => {
  it('useConfig: the V2 roster stays one agent, the V1 roster is the four specialists', async () => {
    const { SLEEP_SPECIALISTS, SLEEP_SPECIALISTS_V1, effectiveSpecialist } = await import('../../../dashboard/src/hooks/useConfig');
    expect([...SLEEP_SPECIALISTS]).toEqual(['sleep-coordinator']);
    expect([...SLEEP_SPECIALISTS_V1]).toEqual(['sleep-tasks', 'sleep-state', 'sleep-product', 'sleep-learn']);
    // A V1 pin outranks the line, as 8a99127b4's effectiveSpecialist did.
    expect(effectiveSpecialist({ model: 'sonnet', specialists: { 'sleep-tasks': { model: 'opus' } } }, 'sleep-tasks')).toEqual({ model: 'opus' });
    expect(effectiveSpecialist({ model: 'sonnet' }, 'sleep-learn')).toEqual({ model: 'sonnet' });
  });

  it('useAutoSleep: the V2 score trigger and the V1 level trigger, on the same route and query', () => {
    const auto = read('hooks/useAutoSleep.ts');
    expect(auto).toContain('export type AutoSleepTrigger = number;');
    expect(auto).toContain("export type AutoSleepTriggerV1 = 'must-sleep' | 'sleepy';");
    expect(auto).toMatch(/export interface AutoSleepStateV1 \{[\s\S]*?approvedAt: string \| null;[\s\S]*?consentStale: boolean;/);
    expect(auto.match(/queryKey: \['sleep-auto'\],/g)?.length).toBe(2);
    expect(auto.match(/api\.put<AutoSleepState(V1)?>\('\/sleep\/auto', body\)/g)?.length).toBe(2);
  });
});
