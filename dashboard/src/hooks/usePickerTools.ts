import { useMemo } from 'react';
import { useI18n } from '../context/I18nContext';
import { FALLBACK_MODEL_CONFIG, type ModelConfig } from '../lib/agentComposer';
import { findRuntimeTool, isDefaultTool, type RuntimeTool } from '../lib/runtimeTools';
import { claudeState, codexState, withRuntime, type PickerToolState } from '../components/sleepy/chat/model-picker/pickerModel';
import { useAgentModelConfig, useAgentTools, useRuntimeTools, type AgentToolInfo } from './useAgentCapabilities';

export interface PickerToolsOptions {
  /**
   * A saved job's surface (`chat`, `super`, `board-quick`, ...): besides the default tool, only the
   * tools whose capability on it is declared and not `no` are listed (`/api/agent-runtime/tools`).
   * `null` = the default tool only (a job no other tool runs). Absent = every tool (a chat).
   */
  surface?: string | null;
  /** A chat lists every tool the route has, a newly registered one included; a job's chip does not. */
  addUnlisted?: boolean;
  /** The chat's effort: a row whose model is marked at it says so. */
  effort?: string;
  /** The default tool's list of the account an open chat runs on (D6); absent = the start account's. */
  modelConfig?: ModelConfig;
  /** The other tools' lists of that account (D6); absent = the start account's. */
  tools?: AgentToolInfo[];
}

/** Whether a tool runs `surface`, by its declared capability: unknown or undeclared is no. */
export function runsSurface(tool: string, surface: string, runtime: readonly RuntimeTool[]): boolean {
  const c = findRuntimeTool(tool, runtime)?.capabilities[surface];
  return !!c && c.state !== 'no';
}

/**
 * Every tool's picker state, built once for the chat's picker, the Super cards and the settings
 * chips: the default tool's own list (`/api/agent/model-config`), every other tool's readiness
 * (`/api/agent/tools`), and what `/api/agent-runtime/tools` knows laid over them (names, capacity
 * marks, rows grouped by model, a new adapter). A saved job's chip passes its `surface`.
 */
export function usePickerTools(_model?: string, o: PickerToolsOptions = {}): PickerToolState[] {
  const { t } = useI18n();
  const ownModelConfig = useAgentModelConfig().data ?? FALLBACK_MODEL_CONFIG;
  const ownTools = useAgentTools().data;
  const modelConfig = o.modelConfig ?? ownModelConfig;
  const tools = o.tools ?? ownTools;
  const runtime = useRuntimeTools().data;
  const addUnlisted = o.addUnlisted ?? false;
  const effort = o.effort ?? '';
  const surface = o.surface;
  return useMemo(() => {
    const rt = runtime ?? [];
    const listed = (tool: string): boolean => surface === undefined ? true : surface === null ? false : runsSurface(tool, surface, rt);
    const others = (tools ?? []).filter((x) => !isDefaultTool(x.tool) && listed(x.tool));
    const states = [claudeState(modelConfig), ...others.map((x) => codexState(x))];
    return withRuntime(states, rt, t, { effort, addUnlisted });
  }, [modelConfig, tools, runtime, surface, addUnlisted, effort, t]);
}
