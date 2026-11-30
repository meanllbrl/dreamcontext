import type { ReactNode } from 'react';
import { useI18n } from '../../../../context/I18nContext';
import { useAgentTools, useClaudeAccounts, useRuntimeTools, useToolAccounts, type AgentToolInfo } from '../../../../hooks/useAgentCapabilities';
import { defaultToolId, isDefaultTool, sameTool, toolLabel, wireIdOf, type RuntimeTool } from '../../../../lib/runtimeTools';
import { SLEEP_SPECIALISTS, type SleepSpecialist } from '../../../../hooks/useConfig';
import { SettingGroup, SettingRow } from '../../SettingRow';
import { ClaudeAccounts } from '../../ClaudeAccounts';
import { CodexAccounts } from '../../ToolAccounts';
import { ToolMark } from '../../../sleepy/chat/model-picker/ModelPicker';
import type { SettingsTarget } from '../../../sleepy/chat/model-picker/ModelPicker';
import { PageHead } from '../controls';
import { pageDescKey, pageTitleKey, type SwModelsTab } from '../sections';
import { HelperChip, JobChip, useAssistantState, type Job } from '../JobChip';
import { ToolRules, useToolRules } from '../ToolRules';
import type { WindowPageProps } from '../SettingsWindow';

/**
 * The tabs: Defaults, then one per tool the registry lists (`/api/agent-runtime/tools`), by its
 * wire id. Before the route answers, the tools `/api/agent/tools` reports stand in, so the page
 * never draws an empty rail.
 */
export function modelsTabs(runtime: readonly RuntimeTool[], bridge: readonly AgentToolInfo[]): Array<{ id: SwModelsTab; name: string }> {
  const ids = runtime.length
    ? runtime.map(wireIdOf)
    : [defaultToolId(runtime), ...bridge.map((x) => x.tool).filter((id) => !isDefaultTool(id, runtime))];
  return [{ id: 'defaults', name: '' }, ...ids.map((id) => ({ id, name: toolLabel(id, runtime) }))];
}

/** Where a "Models ›" / "Add ›" link from a chip or the composer lands in this page. */
export function modelsTabFor(target: SettingsTarget): SwModelsTab {
  if (target === 'accounts') return defaultToolId();
  if (target.startsWith('accounts-')) return target.slice('accounts-'.length);
  return 'defaults';
}

const JOBS: ReadonlyArray<{ job: Job; key: string; kw: string }> = [
  { job: 'chat', key: 'chat', kw: 'chat new chats default model effort opus sonnet codex' },
  { job: 'super', key: 'super', kw: 'super agent model effort' },
  { job: 'assistant', key: 'assistant', kw: 'assistant notch model effort' },
  { job: 'sleep', key: 'sleep', kw: 'sleep line specialist helper model effort' },
];

const HELPER_KEY: Record<SleepSpecialist, string> = {
  'sleep-tasks': 'tasks',
  'sleep-state': 'state',
  'sleep-product': 'product',
  'sleep-learn': 'learn',
};

/**
 * Models (Settings window): Defaults (one chip per job, then the sleep helpers), and one tab per
 * tool with the same template: whether it is in use, its accounts, its own limit rules.
 * Search draws every tab's groups (each carries `data-tab`), so a hit jumps to its tab.
 */
export function ModelsPage({ tab, setTab, searching }: WindowPageProps) {
  const { t } = useI18n();
  const openTab = (target: SettingsTarget) => setTab(modelsTabFor(target));
  const show = (id: SwModelsTab) => searching || tab === id;
  const runtime = useRuntimeTools().data ?? [];
  const bridge = useAgentTools().data ?? [];
  const tabs = modelsTabs(runtime, bridge);
  return (
    <>
      <PageHead title={t(pageTitleKey('models'))} desc={t(pageDescKey('models'))} />
      {!searching && (
        <div className="sw-tabs" role="tablist" aria-label={t(pageTitleKey('models'))}>
          {tabs.map((x) => (
            <button
              key={x.id}
              type="button"
              role="tab"
              aria-selected={tab === x.id}
              className={`sw-tab${tab === x.id ? ' on' : ''}`}
              data-sw-tab={x.id}
              onClick={() => setTab(x.id)}
            >
              {x.id !== 'defaults' && <span className="sw-tab-mark"><ToolMark tool={x.id} /></span>}
              {x.id === 'defaults' ? t('shell.sw.models.defaults') : x.name}
            </button>
          ))}
        </div>
      )}
      {show('defaults') && <DefaultsTab onOpenTab={openTab} />}
      {tabs.filter((x) => x.id !== 'defaults' && show(x.id)).map((x) => (
        isDefaultTool(x.id, runtime) ? <DefaultToolTab key={x.id} tool={x.id} name={x.name} /> : <ToolTab key={x.id} tool={x.id} name={x.name} />
      ))}
    </>
  );
}

function DefaultsTab({ onOpenTab }: { onOpenTab: (t: SettingsTarget) => void }) {
  const { t } = useI18n();
  // A passive chip says why in its row, where it can be read (a disabled button shows no tooltip).
  const noAssistant = useAssistantState().data === 'none';
  return (
    <>
      <SettingGroup tab="defaults">
        {JOBS.map((j) => (
          <SettingRow
            key={j.job}
            id={`job-${j.job}`}
            title={t(`shell.sw.models.${j.key}`)}
            hint={t(`shell.sw.models.${j.key}.h`)}
            keywords={j.kw}
            why={j.job === 'assistant' && noAssistant ? t('shell.sw.models.noAssistant') : undefined}
            control={<JobChip job={j.job} onOpenTab={onOpenTab} />}
          />
        ))}
      </SettingGroup>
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
    </>
  );
}

function UseRow({ tool, title, hint, state }: { tool: string; title: string; hint: string; state: ReactNode }) {
  return (
    <SettingGroup tab={tool}>
      <SettingRow id={`${tool}-use`} title={title} hint={hint} keywords={`tool provider agent cli sign in installed ${tool}`} control={<span className="sw-state">{state}</span>} />
    </SettingGroup>
  );
}

/** The default tool's tab: always on, its own accounts list and limit rules. */
function DefaultToolTab({ tool, name }: { tool: string; name: string }) {
  const { t } = useI18n();
  const n = useClaudeAccounts(true).data?.accounts?.length ?? 0;
  return (
    <>
      <UseRow tool={tool} title={t('shell.sw.models.use').replace('{tool}', name)} hint={useHint(tool, name)} state={t('shell.sw.models.always')} />
      <SettingGroup tab={tool} title={t('shell.sw.models.accounts')}><div className="sw-wide sw-acc"><ClaudeAccounts policy={false} /></div></SettingGroup>
      <ToolRules tool={tool} toolName={name} accountCount={n} />
    </>
  );
}

/** A tool's one-line description: its own when the app has one, else a plain line with its name. */
function useHint(tool: string, name: string): string {
  const { t } = useI18n();
  const key = `shell.sw.models.use.${tool}.h`;
  const own = t(key);
  return own && own !== key ? own : t('shell.sw.models.use.any.h').replace('{tool}', name);
}

/** A bridge tool's state word, read from `GET /api/agent/tools`; blank until it answers. */
function toolState(info: AgentToolInfo | undefined, t: (key: string) => string): string {
  if (!info) return '';
  if (!info.installed) return t('shell.sw.models.state.notInstalled');
  if (!info.signedIn) return t('shell.sw.models.state.signIn');
  return info.ready ? t('shell.sw.models.state.ready') : t('shell.sw.models.state.needsNode');
}

/**
 * Every other tool, one template: whether it is in use, its accounts, and its own limit rules
 * when `src/lib/account-rules.ts` keeps rules for it (a tool with none stored draws none).
 */
function ToolTab({ tool, name }: { tool: string; name: string }) {
  const { t } = useI18n();
  const info = useAgentTools().data?.find((x) => sameTool(x.tool, tool));
  const n = useToolAccounts(tool, true).data?.accounts?.length ?? 0;
  const hasRules = !!useToolRules().data?.[tool];
  return (
    <>
      <UseRow tool={tool} title={t('shell.sw.models.use').replace('{tool}', name)} hint={useHint(tool, name)} state={toolState(info, t)} />
      <SettingGroup tab={tool} title={t('shell.sw.models.accounts')}><div className="sw-wide sw-acc"><CodexAccounts tool={tool} /></div></SettingGroup>
      {hasRules && <ToolRules tool={tool} toolName={name} accountCount={n} />}
    </>
  );
}
