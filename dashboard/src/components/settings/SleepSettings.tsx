import { useState, type JSX } from 'react';
import { useI18n } from '../../context/I18nContext';
import { confirmAction } from '../../lib/desktop';
import { SettingGroup, SettingRow } from './SettingRow';
import { useInstantSave, SaveMark } from './useInstantSave';
import {
  useConfig,
  useUpdateConfig,
  SLEEP_AGENT,
  SLEEP_MODEL_OPTIONS,
  SLEEP_EFFORT_OPTIONS,
  sleepModelPatch,
  sleepModelView,
  useSleepSpecialistDefaults,
} from '../../hooks/useConfig';
import { useAutoSleep, useSetAutoSleep, useCancelAutoSleep, DEFAULT_SLEEP_TRIGGER } from '../../hooks/useAutoSleep';
import { Toggle } from './SettingRow';
import { useAgentModelConfig } from '../../hooks/useAgentCapabilities';
import { modelFamily, servedModelChoices } from '../../lib/agentComposer';
import { useMemoryVersionNumber } from '../../memory-v1/version';
import { SleepSettingsV1 } from './SleepSettingsV1';
import './SleepSettings.css';

/**
 * Settings › Sleep on either memory (plan hafiza-v2-ayar, lane C): a V1 project sees 8a99127b4's
 * screen (SleepSettingsV1.tsx), a V2 project the one below.
 */
export function SleepSettings({ modelRow }: { modelRow?: JSX.Element } = {}): JSX.Element {
  return useMemoryVersionNumber() === 2 ? <SleepSettingsV2 modelRow={modelRow} /> : <SleepSettingsV1 modelRow={modelRow} />;
}

/**
 * Settings › Sleep (D20): background sleep is on by default; one number says when a sleep starts
 * ("Sleep when the score reaches", default 100). The old debt ladder and its consent banner are
 * gone: the score is computed from unreviewed work, and the bar's bands are fixed shares of it.
 *
 * The filing cap is BRAIN-level and rides to teammates in `.config.json`; the background switch
 * and its trigger are machine-local, and the screen says so.
 */

const TRIGGER_MIN = 1;
const TRIGGER_MAX = 1000;
const CAP_MAX = 50;

/** A sleep specialist runs on an exact id; Fable is a deliberate opt-out of this picker. */
const sleepPick = (m: { id: string; resolvedId?: string | null; efforts?: string[] }): string | null =>
  m.resolvedId && modelFamily(m.resolvedId) !== 'fable' ? m.resolvedId : null;

/**
 * `modelRow` (the Settings window, new layout): the sleep model is chosen with one chip in
 * Models, so the selects give way to that row. Classic passes nothing and keeps its two selects.
 * Both read and write through `sleepModelView` / `sleepModelPatch`: one source, so the two screens
 * always show the model the sleep actually runs on.
 */
export function SleepSettingsV2({ modelRow }: { modelRow?: JSX.Element } = {}): JSX.Element {
  const { t } = useI18n();
  // D11: the exact ids Claude Code names today (the constant is first paint only); a saved id stays.
  const served = useAgentModelConfig().data;
  const { data: config } = useConfig();
  const { data: shippedDefaults } = useSleepSpecialistDefaults();
  const updateConfig = useUpdateConfig();

  const capSave = useInstantSave();
  const specialistSave = useInstantSave();

  const cap = config?.sleep?.maxNewTasksPerCycle ?? 5;
  const capOverridden = config?.sleep?.maxNewTasksPerCycle !== undefined;
  const saveCap = (raw: string) => {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > CAP_MAX) return;
    void capSave.save(() => updateConfig.mutateAsync({ sleep: { maxNewTasksPerCycle: n } }));
  };

  const setModel = (field: 'model' | 'effort', value: string) => {
    void specialistSave.save(() => updateConfig.mutateAsync(sleepModelPatch(field, value)));
  };
  const cur = sleepModelView(config?.sleep);
  // What the installed agent file declares: what "Package default" resolves to, named in the option.
  const shipped = shippedDefaults?.[SLEEP_AGENT];
  const defaultLabel = (v: string | null | undefined) =>
    v ? `${t('settings.sleep.package_default')} (${v})` : t('settings.sleep.package_default');
  const sleepLabel = t('shell.sw.models.sleep');

  return (
    <>
      {modelRow ?? (
      <SettingGroup title={t('settings.sleep.specialists')} note={t('settings.sleep.specialists_note')}>
        <div className="sleep-specialists">
          {/* Column headers: two unlabelled dropdowns left you guessing which was which. */}
          <div className="sleep-specialist-row sleep-specialist-head" aria-hidden="true">
            <span />
            <span className="sleep-col-head">{t('settings.sleep.col_model')}</span>
            <span className="sleep-col-head">{t('settings.sleep.col_effort')}</span>
          </div>
          <div className="sleep-specialist-row">
            <span className="sleep-specialist-name">{sleepLabel}</span>
            <select
              className={`settings-text-input sleep-specialist-select${cur.model ? ' sleep-specialist-select--set' : ''}`}
              aria-label={`${sleepLabel}: ${t('settings.sleep.col_model')}`}
              value={cur.model}
              onChange={(e) => setModel('model', e.target.value)}
            >
              <option value="">{defaultLabel(shipped?.model)}</option>
              {servedModelChoices(served, SLEEP_MODEL_OPTIONS, cur.model, sleepPick).map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
            <select
              className={`settings-text-input sleep-specialist-select${cur.effort ? ' sleep-specialist-select--set' : ''}`}
              aria-label={`${sleepLabel}: ${t('settings.sleep.col_effort')}`}
              value={cur.effort}
              onChange={(e) => setModel('effort', e.target.value)}
            >
              <option value="">{defaultLabel(shipped?.effort)}</option>
              {SLEEP_EFFORT_OPTIONS.map((e) => <option key={e} value={e}>{e}</option>)}
            </select>
          </div>
        </div>
        <SaveMark state={specialistSave.state} />
      </SettingGroup>
      )}

      <AutoSleepBlock />

      <SettingGroup title={t('settings.sleep.filing')}>
        <SettingRow
          title={t('settings.sleep.cap')}
          hint={t('settings.sleep.cap_hint')}
          more={t('settings.sleep.cap_more')}
          control={
            <input
              className="settings-text-input sleep-cap-input"
              type="number"
              inputMode="numeric"
              min={0}
              max={CAP_MAX}
              defaultValue={String(cap)}
              placeholder="5"
              aria-label={t('settings.sleep.cap')}
              onBlur={(e) => saveCap(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') saveCap((e.target as HTMLInputElement).value); }}
            />
          }
          status={
            <>
              {capOverridden && <span className="sleep-threshold-mark">{t('settings.sleep.overridden')}</span>}
              <SaveMark state={capSave.state} />
            </>
          }
        />
      </SettingGroup>
    </>
  );
}


/**
 * Background auto-sleep: MACHINE-LOCAL, on by default (D8, D20), and the screen says so.
 * One number starts a sleep; how to stop a running one is on screen, not in a doc.
 */
function AutoSleepBlock(): JSX.Element {
  const { t } = useI18n();
  const { data: auto, isSuccess: loaded } = useAutoSleep();
  const setAuto = useSetAutoSleep();
  const cancel = useCancelAutoSleep();
  const save = useInstantSave();

  const enabled = auto?.enabled ?? true;
  const trigger = auto?.trigger ?? DEFAULT_SLEEP_TRIGGER;
  const job = auto?.job ?? null;
  const live = auto?.jobLive ?? false;
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? String(trigger);
  const n = Number(shown);
  const bad = !Number.isInteger(n) || n < TRIGGER_MIN || n > TRIGGER_MAX;

  const set = (next: { enabled: boolean; trigger?: number }) => {
    void save.save(() => setAuto.mutateAsync(next));
  };
  const saveTrigger = () => {
    if (!loaded) return;
    if (bad || n === trigger) { if (!bad) setDraft(null); return; }
    void save.save(async () => { await setAuto.mutateAsync({ enabled, trigger: n }); setDraft(null); });
  };

  return (
    <SettingGroup title={t('settings.sleep.auto')} note={t('settings.sleep.auto_note')}>
      <SettingRow
        title={t('settings.sleep.auto_toggle')}
        hint={auto?.unreadable ? t('settings.sleep.auto_unreadable') : t('settings.sleep.auto_toggle_hint')}
        tone={auto?.unreadable ? 'warn' : 'default'}
        more={t('settings.sleep.auto_more')}
        control={
          // Until the setting is read, the screen shows the defaults: a toggle then would write
          // the default trigger over a custom one, so both controls wait for the read.
          <Toggle
            checked={enabled}
            disabled={!loaded || setAuto.isPending}
            onChange={(next) => set({ enabled: next, trigger })}
          />
        }
        status={<SaveMark state={save.state} />}
      />

      <SettingRow
        title={t('settings.sleep.auto_trigger')}
        hint={t('settings.sleep.auto_trigger_hint')}
        control={
          <input
            className={`settings-text-input sleep-cap-input${bad ? ' sleep-threshold-input--bad' : ''}`}
            type="number"
            inputMode="numeric"
            min={TRIGGER_MIN}
            max={TRIGGER_MAX}
            value={shown}
            disabled={!loaded}
            placeholder={String(DEFAULT_SLEEP_TRIGGER)}
            aria-label={t('settings.sleep.auto_trigger')}
            aria-invalid={bad}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={saveTrigger}
            onKeyDown={(e) => { if (e.key === 'Enter') saveTrigger(); }}
          />
        }
        status={trigger === DEFAULT_SLEEP_TRIGGER ? undefined : <span className="sleep-threshold-mark">{t('settings.sleep.is_default').replace('{n}', String(DEFAULT_SLEEP_TRIGGER))}</span>}
      />
      {bad && <p className="settings-test-err" role="alert">✗ {t('settings.sleep.err_range')}</p>}

      {job && (
        <div className={`sleep-job${live ? ' sleep-job--live' : ''}`}>
          <span className="sleep-job-text">
            {live
              ? t('settings.sleep.job_running').replace('{time}', new Date(job.startedAt).toLocaleTimeString())
              : t('settings.sleep.job_last').replace('{status}', job.status)}
          </span>
          {live && (
            <button
              type="button"
              className="settings-btn settings-btn--quiet"
              disabled={cancel.isPending}
              // The pid and start time are shown so the person confirming knows
              // exactly what they are stopping — the same bar the CLI holds.
              // `confirmAction`, never `window.confirm`: the latter is inert in
              // the desktop webview, so the button would silently do nothing.
              onClick={() => {
                void (async () => {
                  const ok = await confirmAction({
                    title: t('settings.sleep.job_cancel'),
                    body: t('settings.sleep.job_confirm')
                      .replace('{pid}', String(job.pid))
                      .replace('{time}', new Date(job.startedAt).toLocaleTimeString()),
                    confirmLabel: t('settings.sleep.job_cancel'),
                    destructive: true,
                  });
                  if (ok) cancel.mutate();
                })();
              }}
            >
              {t('settings.sleep.job_cancel')}
            </button>
          )}
          {job.summary && !live && <span className="dc-muted sleep-job-summary">{job.summary.slice(0, 200)}</span>}
          {job.error && <span className="settings-test-err sleep-job-summary">{job.error.slice(0, 200)}</span>}
        </div>
      )}
    </SettingGroup>
  );
}
