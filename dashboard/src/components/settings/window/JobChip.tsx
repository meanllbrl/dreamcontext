import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useI18n } from '../../../context/I18nContext';
import { useAgentModelConfig, useAgentTools, useRuntimeTools, codexModelConfig } from '../../../hooks/useAgentCapabilities';
import { capOf, capRuns, defaultToolId, isDefaultTool, sameTool, wireIdOf, type RuntimeTool } from '../../../lib/runtimeTools';
import {
  SLEEP_EFFORT_OPTIONS, useConfig, useSleepSpecialistDefaults, useUpdateConfig, type SleepSpecialist,
} from '../../../hooks/useConfig';
import { FALLBACK_MODEL_CONFIG } from '../../../lib/agentComposer';
import { SUPER_EFFORT_CHOICES, chatDefaultEffortPatch, chatDefaultPatch, savedChatDefault, savedSuperDefault, savesDefault, superDefaultPatch, type AgentSettings } from '../../../lib/agentSettings';
import { getAssistantStatus, saveProfile } from '../../../lib/assistantProfile';
import { SaveMark, useInstantSave } from '../useInstantSave';
import { ModelChip } from './ModelChip';
import type { SettingsTarget } from '../../sleepy/chat/model-picker/ModelPicker';
import { useAgentCfg } from './useAgentCfg';

export type Job = 'chat' | 'super' | 'assistant' | 'sleep';

/** MIRRORED from `src/lib/assistant/home.ts`: what the Assistant runs on before anyone picks. */
const ASSISTANT_DEFAULT = { model: 'sonnet', effort: 'medium' } as const;

/** A refused write is not a save (`patchAgentSettings` resolves `{ ok: false }`). */
function useCfgWrite() {
  const { cfg, update } = useAgentCfg();
  const save = useInstantSave();
  const write = (patch: Partial<AgentSettings>) => {
    void save.save(async () => { if (!(await update(patch))) throw new Error('not saved'); });
  };
  return { cfg, write, state: save.state };
}

/**
 * One job's chip: the same choice wherever the job appears (its own page and Models →
 * Defaults). Each writes the job's existing key; a tool the job cannot run on is passive in
 * the picker and says why.
 */
export function JobChip({ job, onOpenTab }: { job: Job; onOpenTab?: (t: SettingsTarget) => void }) {
  if (job === 'chat') return <ChatChip onOpenTab={onOpenTab} />;
  if (job === 'super') return <SuperChip />;
  if (job === 'assistant') return <AssistantChip />;
  return <SleepChip />;
}

/** Every tool but the default one, passive with `why` (a chip whose setting keeps the default tool only). */
function othersLocked(runtime: readonly RuntimeTool[], why: string): Record<string, string> {
  return Object.fromEntries(runtime.map(wireIdOf).filter((id) => !isDefaultTool(id, runtime)).map((id) => [id, why]));
}

function ChatChip({ onOpenTab }: { onOpenTab?: (t: SettingsTarget) => void }) {
  const { t } = useI18n();
  const { cfg, write, state } = useCfgWrite();
  const own = useAgentModelConfig().data ?? FALLBACK_MODEL_CONFIG;
  const saved = cfg ? savedChatDefault(cfg) : null;
  const other = codexModelConfig(useAgentTools().data?.find((x) => !!saved?.tool && sameTool(x.tool, saved.tool)));
  // The chip lists every tool that runs a chat (surface `chat`); this setting stores only the
  // default tool and SAVED_DEFAULT_TOOLS, so any other tool is shown, passive, with the way to use it.
  const runtime = useRuntimeTools().data ?? [];
  const unsaved = Object.fromEntries(runtime.map(wireIdOf).filter((id) => !isDefaultTool(id, runtime) && !savesDefault(id)).map((id) => [id, t('shell.sw.locked.chatTool')]));
  if (!cfg || !saved) return null;
  return (
    <>
      <SaveMark state={state} />
      <ModelChip
        label={t('shell.sw.models.chat')}
        testId="sw-chip-chat"
        surface="chat"
        {...(Object.keys(unsaved).length ? { target: { lockedTools: unsaved } } : {})}
        value={{ tool: saved.tool || defaultToolId(runtime), model: saved.model, effort: saved.effort }}
        fallback={saved.tool
          ? { model: other?.defaultModel ?? '', effort: other?.defaultEffort ?? '' }
          : { model: own.defaultModel, effort: own.defaultEffort }}
        onPick={(tool, model) => write(chatDefaultPatch(tool, model))}
        onEffort={(effort) => write(chatDefaultEffortPatch(cfg, effort))}
        onOpenTab={onOpenTab}
      />
    </>
  );
}

function SuperChip() {
  const { t } = useI18n();
  const { cfg, write, state } = useCfgWrite();
  // This chip writes the Super's tool WITH its model (one pair, plan codex-her-yerde D12): a tool
  // the setting stores is pickable; any other is passive and says why.
  const runtime = useRuntimeTools().data ?? [];
  const others = Object.fromEntries(runtime.map(wireIdOf).filter((id) => !isDefaultTool(id, runtime) && !savesDefault(id))
    .map((id) => [id, capRuns(capOf(id, 'super', runtime)) ? t('shell.sw.locked.chatTool') : t('shell.sw.locked.super')]));
  if (!cfg) return null;
  const saved = savedSuperDefault(cfg);
  return (
    <>
      <SaveMark state={state} />
      <ModelChip
        label={t('shell.sw.models.super')}
        surface="super"
        testId="sw-chip-super"
        value={{ tool: saved.tool || defaultToolId(runtime), model: saved.model, effort: saved.effort }}
        target={{ lockedTools: others, ...(saved.tool ? {} : { efforts: [...SUPER_EFFORT_CHOICES] }) }}
        onPick={(tool, model) => { const to = isDefaultTool(tool, runtime) ? '' : tool; write(superDefaultPatch(to, model, to === saved.tool ? undefined : '')); }}
        onEffort={(effort) => write({ superEffort: effort })}
      />
    </>
  );
}

const ASSISTANT_KEY = ['sw-assistant-status'] as const;
type AssistantState = { model: string; effort: string } | 'none';

/** Whether this computer has an Assistant, and what it runs on. Shared by the chip and its row
 *  (which says why the chip is passive). The status route answers before the Assistant exists
 *  (the profile route is a 404 then). */
export function useAssistantState() {
  return useQuery<AssistantState>({
    queryKey: ASSISTANT_KEY,
    // A failed read is no answer (data stays undefined, the chip passive and silent): it must not
    // claim there is no assistant.
    queryFn: () => getAssistantStatus().then(
      (st): AssistantState => (st.exists && st.config ? { model: st.config.model ?? '', effort: st.config.effort ?? '' } : 'none'),
    ),
    retry: false,
  });
}

function AssistantChip() {
  const { t } = useI18n();
  const save = useInstantSave();
  const qc = useQueryClient();
  const a = useAssistantState().data ?? null;
  const runtime = useRuntimeTools().data ?? [];
  const cur = a && a !== 'none' ? a : { model: '', effort: '' };
  const write = (patch: { model?: string; effort?: string }) => {
    void save.save(async () => {
      const c = await saveProfile(patch);
      qc.setQueryData<AssistantState>(ASSISTANT_KEY, { model: c.model ?? '', effort: c.effort ?? '' });
    });
  };
  return (
    <>
      <SaveMark state={save.state} />
      <ModelChip
        label={t('shell.sw.models.assistant')}
        testId="sw-chip-assistant"
        value={{ tool: defaultToolId(), model: cur.model, effort: cur.effort }}
        fallback={ASSISTANT_DEFAULT}
        disabled={a === null || a === 'none'}
        why={a === 'none' ? t('shell.sw.models.noAssistant') : undefined}
        target={{ lockedTools: othersLocked(runtime, t('shell.sw.locked.assistant')) }}
        onPick={(_tool, model) => write({ model })}
        onEffort={(effort) => write({ effort })}
      />
    </>
  );
}

/** The Sleep line: every helper that is not pinned follows it. */
function SleepChip() {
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
