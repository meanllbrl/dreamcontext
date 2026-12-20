import { useI18nV1 as useI18n } from './version';
import { SLEEP_SPECIALISTS_V1 as SLEEP_SPECIALISTS, type SleepSpecialistV1 as SleepSpecialist } from '../hooks/useConfig';
import { SettingGroup, SettingRow } from '../components/settings/SettingRow';
import { HelperChip } from './JobChipV1';

/*
 * Memory V1 (plan hafiza-v2-ayar, lane C): 8a99127b4's "Sleep helpers" group of Models › Defaults
 * (components/settings/window/pages/ModelsPage.tsx), kept whole. ModelsPage draws it under the job
 * rows for a V1 project only.
 */

const HELPER_KEY: Record<SleepSpecialist, string> = {
  'sleep-tasks': 'tasks',
  'sleep-state': 'state',
  'sleep-product': 'product',
  'sleep-learn': 'learn',
};

/** The search words of the Sleep job row on a V1 project (8a99127b4's JOBS entry). */
export const SLEEP_JOB_KEYWORDS_V1 = 'sleep line specialist helper model effort';

export function SleepHelpersV1() {
  const { t } = useI18n();
  return (
    <SettingGroup tab="defaults" title={t('shell.sw.models.helpers')} note={t('shell.sw.models.helpers.note')}>
      {SLEEP_SPECIALISTS.map((n) => (
        <SettingRow
          key={n}
          id={`helper-${HELPER_KEY[n]}`}
          title={t(`shell.sw.models.helper.${HELPER_KEY[n]}`)}
          hint={t(`shell.sw.models.helper.${HELPER_KEY[n]}.h`)}
          keywords={`sleep helper specialist ${HELPER_KEY[n]} model effort`}
          control={<HelperChip name={n} label={t(`shell.sw.models.helper.${HELPER_KEY[n]}`)} />}
        />
      ))}
    </SettingGroup>
  );
}
