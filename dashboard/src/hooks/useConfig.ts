import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../context/VaultContext';

// ─── Types (duplicated client-side — can't import from src/lib) ───────────────

export type PlatformId = 'claude';

export interface ClickUpConfig {
  teamId?: string;
  spaceId?: string;
  listId?: string;
  changelogTarget?: 'comments';
}

export interface GitHubConfig {
  owner?: string;
  repo?: string;
  changelogTarget?: 'comments';
}

/** The one sleep agent whose model/effort is tunable (mirrors SLEEP_SPECIALISTS). */
export const SLEEP_SPECIALISTS = [
  'sleep-coordinator',
] as const;
export type SleepSpecialist = (typeof SLEEP_SPECIALISTS)[number];

/**
 * Memory V1 (plan hafiza-v2-ayar): the four sleep specialists a V1 project tunes one by one
 * (8a99127b4's SLEEP_SPECIALISTS). A V1 screen reads these; a V2 screen reads the one above.
 */
export const SLEEP_SPECIALISTS_V1 = [
  'sleep-tasks', 'sleep-state', 'sleep-product', 'sleep-learn',
] as const;
export type SleepSpecialistV1 = (typeof SLEEP_SPECIALISTS_V1)[number];
/** Any sleep agent a config may pin, on either memory version. */
export type AnySleepSpecialist = SleepSpecialist | SleepSpecialistV1;

/** Models the UI offers: the current ids of src/lib/model-facts.ts (pinned by model-facts.test.ts).
 *  The CLI additionally accepts an unknown id behind
 *  `--allow-unknown`; the UI deliberately does not — a picker is not the place
 *  to type a model this build has never heard of. */
export const SLEEP_MODEL_OPTIONS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] as const;
export const SLEEP_EFFORT_OPTIONS = ['low', 'medium', 'high'] as const;

export interface SleepSpecialistConfig {
  model?: string;
  effort?: 'low' | 'medium' | 'high';
}

export interface SleepConfig {
  thresholds?: { drowsy?: number; sleepy?: number; mustSleep?: number };
  /** The Sleep line every unpinned specialist follows (absent = each keeps its own). */
  model?: string;
  effort?: 'low' | 'medium' | 'high';
  specialists?: Partial<Record<AnySleepSpecialist, SleepSpecialistConfig>>;
  maxNewTasksPerCycle?: number;
}

/** A PATCH of the sleep block. `null` on any field means "reset to default". */
/** What one specialist runs on: its pin, else the Sleep line (mirrors `effectiveSpecialist`). */
export function effectiveSpecialist(config: SleepConfig | undefined, name: AnySleepSpecialist): SleepSpecialistConfig | undefined {
  const own = config?.specialists?.[name];
  const model = own?.model ?? config?.model;
  const effort = own?.effort ?? config?.effort;
  if (model === undefined && effort === undefined) return undefined;
  return { ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}) };
}

/** The one sleep agent (D10). */
export const SLEEP_AGENT: SleepSpecialist = 'sleep-coordinator';

/**
 * The sleep model every screen shows (end review: two sources): what the coordinator actually
 * runs on, its own pin first, else the Sleep line. Empty = the installed agent's default.
 */
export function sleepModelView(config: SleepConfig | undefined): { model: string; effort: string } {
  const eff = effectiveSpecialist(config, SLEEP_AGENT);
  return { model: eff?.model ?? '', effort: eff?.effort ?? '' };
}

/**
 * The one write for the sleep model: the Sleep line, with the coordinator's own pin for that field
 * cleared in the same patch, so no pin left by an older screen can outrank what was just picked.
 * An empty value returns the field to the installed default.
 */
export function sleepModelPatch(field: 'model' | 'effort', value: string): ConfigPatch {
  const v = value === '' ? null : value;
  return {
    sleep: {
      ...(field === 'model' ? { model: v } : { effort: v as SleepConfigPatch['effort'] }),
      // The server reads `null` on a pin field as "clear it" (sleep-settings.ts).
      specialists: { [SLEEP_AGENT]: { [field]: null } } as never,
    },
  };
}

export interface SleepConfigPatch {
  thresholds?: { drowsy?: number | null; sleepy?: number | null; mustSleep?: number | null } | null;
  model?: string | null;
  effort?: 'low' | 'medium' | 'high' | null;
  specialists?: Partial<Record<AnySleepSpecialist, SleepSpecialistConfig | null>> | null;
  maxNewTasksPerCycle?: number | null;
}

export interface SetupConfig {
  platforms: PlatformId[];
  /** @deprecated Skill packs are gone (2026-11-11); kept only because old configs carry it. */
  packs?: string[];
  multiProduct: false | string[];
  setupVersion: string;
  disableNativeMemory: boolean;
  taskBackend?: 'local' | 'clickup' | 'github';
  cloudTaskManagement?: boolean;
  clickup?: ClickUpConfig;
  github?: GitHubConfig;
  sleep?: SleepConfig;
  /** Cross-project federation read gate (issue #25). Default FALSE (private). */
}

interface ConfigResponse {
  config: SetupConfig | null;
}

interface ConfigUpdateResponse {
  config: SetupConfig;
}

/** Allowed PATCH fields — deliberately restricted to prevent allow-list bypass. */
export interface ConfigPatch {
  platforms?: PlatformId[];
  disableNativeMemory?: boolean;
  taskBackend?: 'local' | 'clickup' | 'github';
  cloudTaskManagement?: boolean;
  clickup?: ClickUpConfig;
  github?: GitHubConfig;
  sleep?: SleepConfigPatch;
}

// ─── Hooks ────────────────────────────────────────────────────────────────────

export function useConfig() {
  const api = useApi();
  return useQuery({
    queryKey: ['config'],
    queryFn: () => api.get<ConfigResponse>('/config'),
    select: (data) => data.config,
  });
}

/**
 * What each INSTALLED sleep agent currently declares in its frontmatter.
 *
 * The "Package default" option is meaningless on its own — this is what lets the
 * picker name the value it would fall back to. Read-only; the same source
 * `dreamcontext sleep config` prints.
 */
export interface SleepSpecialistDefaults {
  /** V2 serves the coordinator; a V1 project's server serves the four specialists. */
  defaults: Record<SleepSpecialist, { model: string | null; effort: string | null }>
    & Partial<Record<SleepSpecialistV1, { model: string | null; effort: string | null }>>;
}

export function useSleepSpecialistDefaults() {
  const api = useApi();
  return useQuery({
    queryKey: ['sleep-specialist-defaults'],
    queryFn: () => api.get<SleepSpecialistDefaults>('/sleep/specialists'),
    select: (d) => d.defaults,
  });
}

export function useUpdateConfig() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (patch: ConfigPatch) =>
      api.patch<ConfigUpdateResponse>('/config', patch),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['config'] });
      // A threshold change re-levels every sleep surface, so the /api/sleep
      // payload (which carries the resolved ladder) has to be refetched too.
      queryClient.invalidateQueries({ queryKey: ['sleep'] });
      // A model/effort change is written into the agent file, so the "package
      // default" the picker reports changes with it.
      queryClient.invalidateQueries({ queryKey: ['sleep-specialist-defaults'] });
    },
  });
}
