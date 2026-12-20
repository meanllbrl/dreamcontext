/**
 * The sleep-specialist half of 8a99127b4's `setup-config.ts`, for V1 code (plan hafiza-v2-ayar
 * C2, D3). The file itself is shared: `readSetupConfig` / `readBrainLocal` in ../setup-config.ts
 * already read a V1 brain the way 8a99127b4 did (the four pins kept, the approved auto-sleep
 * block). This module gives the V1 copies 8a99127b4's names and types over those reads.
 */
import {
  readBrainLocal as readBrainLocalShared,
  readSetupConfig as readSetupConfigShared,
  writeBrainLocal as writeBrainLocalShared,
  SLEEP_SPECIALISTS_V1,
  type AutoSleepSettingV1,
  type BrainLocalState as BrainLocalStateShared,
  type SetupConfig as SetupConfigShared,
  type SleepConfig as SleepConfigShared,
  type SleepSpecialistConfig,
} from '../setup-config.js';

import { updateSetupConfig as updateSetupConfigShared } from '../setup-config.js';

export type { SleepSpecialistConfig } from '../setup-config.js';

/** Merge-write `.config.json` (the shared writer keeps every key it does not model). */
export function updateSetupConfig(projectRoot: string, patch: Partial<SetupConfig>): SetupConfig {
  return updateSetupConfigShared(projectRoot, patch as unknown as Partial<SetupConfigShared>) as unknown as SetupConfig;
}

/** Proactive learning is on for this brain. */
export function isLearningEnabled(config: { learning?: { enabled: boolean } } | null | undefined): boolean {
  return config?.learning?.enabled === true;
}

/** The four sleep-cycle specialists whose model/effort are tunable per brain. */
export const SLEEP_SPECIALISTS = SLEEP_SPECIALISTS_V1;

/**
 * Specialists dreamcontext once shipped and has retired. They are no longer
 * tunable, dispatched or installed; the name is kept so code that must stay
 * compatible with older brains (the auto-sleep consent fingerprint, a config
 * still carrying an override for one) can recognise it. An override for a
 * retired name in `.config.json` is dropped silently by the parser.
 */
export const RETIRED_SLEEP_SPECIALISTS = ['sleep-federation', 'sleep-migration'] as const;
export type SleepSpecialist = (typeof SLEEP_SPECIALISTS)[number];

export function isSleepSpecialist(v: unknown): v is SleepSpecialist {
  return typeof v === 'string' && (SLEEP_SPECIALISTS as readonly string[]).includes(v);
}

/** The synced sleep block as a V1 brain holds it: the four specialists' pins. */
export type SleepConfig = Omit<SleepConfigShared, 'specialists'> & {
  specialists?: Partial<Record<string, SleepSpecialistConfig>>;
};

export type SetupConfig = Omit<SetupConfigShared, 'sleep'> & { sleep?: SleepConfig };

/** The machine-local file as a V1 brain holds it: 8a99127b4's approved auto-sleep block. */
export type BrainLocalState = Omit<BrainLocalStateShared, 'autoSleep'> & { autoSleep?: AutoSleepSettingV1 };

/** `.config.json` of a V1 brain (the shared reader already kept the four pins). */
export function readSetupConfig(projectRoot: string): SetupConfig | null {
  return readSetupConfigShared(projectRoot) as unknown as SetupConfig | null;
}

/** `.brain-local.json` of a V1 brain (the shared reader already read it as 8a99127b4 did). */
export function readBrainLocal(projectRoot: string): BrainLocalState {
  return readBrainLocalShared(projectRoot) as unknown as BrainLocalState;
}

/** Merge-write `.brain-local.json` (the shared atomic writer). */
export function writeBrainLocal(projectRoot: string, patch: Partial<BrainLocalState>): BrainLocalState {
  return writeBrainLocalShared(projectRoot, patch as unknown as Partial<BrainLocalStateShared>) as unknown as BrainLocalState;
}

/**
 * What one specialist actually runs on: its own pin, else the Sleep line, else
 * nothing (the packaged frontmatter stays). Per field, so a helper that pins
 * only its model still follows the line's effort. Every reader that injects or
 * fingerprints a specialist's model goes through here, so the agent file, the
 * auto-sleep consent and Settings can never disagree about what will run.
 */
export function effectiveSpecialist(
  config: { model?: string; effort?: SleepSpecialistConfig['effort']; specialists?: Partial<Record<string, SleepSpecialistConfig>> } | null | undefined,
  name: SleepSpecialist,
): SleepSpecialistConfig | undefined {
  const own = config?.specialists?.[name];
  const model = own?.model ?? config?.model;
  const effort = own?.effort ?? config?.effort;
  if (model === undefined && effort === undefined) return undefined;
  return { ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}) };
}
