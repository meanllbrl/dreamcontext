import { useI18nV1 as useI18n } from './version';
import { useRuntimeTools } from '../hooks/useAgentCapabilities';
import { defaultToolId, isDefaultTool, wireIdOf, type RuntimeTool } from '../lib/runtimeTools';
import {
  SLEEP_EFFORT_OPTIONS, useConfig, useSleepSpecialistDefaults, useUpdateConfig, type SleepSpecialistV1 as SleepSpecialist,
} from '../hooks/useConfig';
import { SaveMark, useInstantSave } from '../components/settings/useInstantSave';
import { ModelChip } from '../components/settings/window/ModelChip';

/*
 * Memory V1 (plan hafiza-v2-ayar, lane C): 8a99127b4's Sleep line and sleep-helper chips from
 * components/settings/window/JobChip.tsx, kept whole, renamed only (`SleepChip` → `SleepChipV1`).
 * JobChip.tsx shows `SleepChipV1` for a V1 project; ModelsHelpersV1.tsx draws the helper rows.
 */

/** Every tool but the default one, passive with `why` (copied from JobChip.tsx, so no import cycle). */
function othersLocked(runtime: readonly RuntimeTool[], why: string): Record<string, string> {
  return Object.fromEntries(runtime.map(wireIdOf).filter((id) => !isDefaultTool(id, runtime)).map((id) => [id, why]));
}

/** The Sleep line: every helper that is not pinned follows it. */
export function SleepChipV1() {
  const { t } = useI18n();
  const { data: config } = useConfig();
  const update = useUpdateConfig();
  const save = useInstantSave();
  const line = config?.sleep;
  const runtime = useRuntimeTools().data ?? [];
  const write = (patch: { model?: string; effort?: 'low' | 'medium' | 'high' }) => {
    void save.save(() => update.mutateAsync({ sleep: patch }));
  };
  return (
    <>
      <SaveMark state={save.state} />
      <ModelChip
        label={t('shell.sw.models.sleep')}
        testId="sw-chip-sleep"
        value={{ tool: defaultToolId(), model: line?.model ?? '', effort: line?.effort ?? '' }}
        fallback={{ model: '', effort: '', text: t('shell.sw.models.sleep.unset') }}
        target={{ lockedTools: othersLocked(runtime, t('shell.sw.locked.sleep')), efforts: [...SLEEP_EFFORT_OPTIONS] }}
        onPick={(_tool, model) => write({ model })}
        onEffort={(effort) => write({ effort: effort as 'low' | 'medium' | 'high' })}
      />
    </>
  );
}

/**
 * One sleep helper: follows the Sleep line until it is given its own model; ↺ returns it to
 * the line. With no line and no pin it runs on its own shipped default.
 */
export function HelperChip({ name, label }: { name: SleepSpecialist; label: string }) {
  const { t } = useI18n();
  const { data: config } = useConfig();
  const { data: shipped } = useSleepSpecialistDefaults();
  const update = useUpdateConfig();
  const save = useInstantSave();
  const pin = config?.sleep?.specialists?.[name];
  const pinned = !!(pin?.model || pin?.effort);
  const runtime = useRuntimeTools().data ?? [];
  const follows = {
    model: config?.sleep?.model ?? shipped?.[name]?.model ?? '',
    effort: config?.sleep?.effort ?? shipped?.[name]?.effort ?? '',
  };
  const write = (patch: { model?: string; effort?: 'low' | 'medium' | 'high' } | null) => {
    void save.save(() => update.mutateAsync({ sleep: { specialists: { [name]: patch } } }));
  };
  return (
    <>
      <SaveMark state={save.state} />
      {pinned && (
        <button type="button" className="sw-reset" onClick={() => write(null)} title={t('shell.sw.models.helper.reset')} aria-label={`${label}: ${t('shell.sw.models.helper.reset')}`} data-testid={`sw-helper-reset-${name}`}>↺</button>
      )}
      <ModelChip
        label={label}
        testId={`sw-chip-${name}`}
        value={{ tool: defaultToolId(), model: pin?.model ?? '', effort: pin?.effort ?? '' }}
        fallback={follows.model ? follows : { ...follows, text: t('shell.sw.models.sleep.unset') }}
        inherited={!pinned}
        target={{ lockedTools: othersLocked(runtime, t('shell.sw.locked.sleep')), efforts: [...SLEEP_EFFORT_OPTIONS] }}
        onPick={(_tool, model) => write({ model })}
        onEffort={(effort) => write({ effort: effort as 'low' | 'medium' | 'high' })}
      />
    </>
  );
}
