import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../context/VaultContext';
import type { SleepThresholds as SleepThresholdsPayload } from './sleepLevels';

interface SessionRecord {
  session_id: string;
  transcript_path: string | null;
  stopped_at: string | null;
  last_assistant_message: string | null;
  change_count: number | null;
  tool_count: number | null;
  score: number | null;
}

interface FieldChange {
  field: string;
  from: string | number | boolean | string[] | null;
  to: string | number | boolean | string[] | null;
}

interface DashboardChange {
  timestamp: string;
  entity: string;
  action: string;
  target: string;
  field?: string;
  fields?: FieldChange[];
  summary: string;
}

interface Bookmark {
  id: string;
  text: string;
  salience: number;
  session_id: string | null;
  created_at: string;
}

/** Mirrors `recall_mode` in `_dream_context/state/.sleep.json` (default 'haiku'). */
export type RecallMode = 'haiku' | 'raw' | 'hybrid' | 'off';

export interface SleepState {
  /** The exact persisted ledger — the sum of finalized session scores. */
  debt: number;
  /**
   * The sleep score (D8): unreviewed work since the synced review mark, the same number the
   * background sleep starts on. Display and level on it, not on `debt`.
   * Optional so an older server (or a cached response) degrades to `debt`.
   */
  effective_debt?: number;
  /** Same value as `effective_debt`, named for what it is. */
  score?: number;
  /** What the score is made of. */
  score_parts?: { sessions: number; brainDiff: number; ownerWords: number; checks: number };
  /** The score that starts a sleep on this machine: the bar's maximum. */
  trigger?: number;
  /** Background sleep is on for this machine. */
  auto_enabled?: boolean;
  /** The session ledger alone. */
  ledger_debt?: number;
  /** The estimated slice of `effective_debt` from sessions awaiting analysis. */
  provisional_debt?: number;
  /** How many sessions that estimate covers. */
  pending_sessions?: number;
  last_sleep: string | null;
  last_sleep_summary: string | null;
  sleep_started_at: string | null;
  sessions_since_last_sleep?: number;
  sessions: SessionRecord[];
  bookmarks?: Bookmark[];
  dashboard_changes: DashboardChange[];
  recall_mode?: RecallMode;
  /** The display bands (40%, 67%, 100% of the trigger) from the server. Optional so an older
   *  server (or a cached response) degrades to the shipped defaults. */
  thresholds?: SleepThresholdsPayload;
}

export type { Bookmark, SessionRecord, DashboardChange };

// Debt thresholds and the level ladder live in `./sleepLevels` — a pure module
// with no React/network imports, so the drift test can import and exercise it
// (including the DYNAMIC path) instead of parsing it as text. Re-exported here
// because every existing consumer imports them from this hook.
export {
  DEFAULT_DEBT_DROWSY,
  DEFAULT_DEBT_SLEEPY,
  DEFAULT_DEBT_MUST_SLEEP,
  DEFAULT_SLEEP_THRESHOLDS,
  sleepThresholds,
  sleepDebtMax,
  getSleepLevel,
  getSleepLevelKey,
  getSleepMood,
  sleepRangeLabels,
  scoreBands,
} from './sleepLevels';
export type { SleepThresholds } from './sleepLevels';

/**
 * The number every surface should SHOW and level on: the server's sleep score (D8) when
 * present, falling back to the raw ledger for an older server.
 */
export function displayDebt(sleep: Pick<SleepState, 'debt' | 'effective_debt'>): number {
  return Math.max(0, sleep.effective_debt ?? sleep.debt);
}

export function useSleep() {
  const api = useApi();
  return useQuery({
    queryKey: ['sleep'],
    queryFn: () => api.get<SleepState>('/sleep'),
  });
}

/**
 * The vault's effective recall mode (default 'haiku'), shared by the search
 * surfaces so they can reflect it — notably: when it's 'hybrid', search runs
 * BM25+dense locally and the Haiku "Intelligent" toggle is redundant (hidden).
 */
export function useRecallMode(): RecallMode {
  const { data } = useSleep();
  return data?.recall_mode ?? 'haiku';
}

const SLEEP_UPDATE_KEY = ['sleep-update'] as const;

/**
 * PATCH /api/sleep — partial update (recall_mode, manual debt). Returns the fresh state.
 *
 * A recall-mode pick shows at once: the cache takes the new mode before the request leaves, and an
 * error puts the old one back. With two picks in flight, only the LAST answer is written, so an
 * earlier reply cannot flip the choice back for a moment.
 */
export function useUpdateSleep() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationKey: SLEEP_UPDATE_KEY,
    mutationFn: (patch: { recall_mode?: RecallMode; debt?: number }) =>
      api.patch<SleepState>('/sleep', patch),
    onMutate: async (patch) => {
      await queryClient.cancelQueries({ queryKey: ['sleep'] });
      const prev = queryClient.getQueryData<SleepState>(['sleep']);
      if (prev && patch.recall_mode) {
        queryClient.setQueryData<SleepState>(['sleep'], { ...prev, recall_mode: patch.recall_mode });
      }
      return { prev };
    },
    onError: (_err, _patch, ctx) => {
      if (queryClient.isMutating({ mutationKey: SLEEP_UPDATE_KEY }) <= 1 && ctx?.prev) queryClient.setQueryData(['sleep'], ctx.prev);
      else void queryClient.invalidateQueries({ queryKey: ['sleep'] });
    },
    onSuccess: (data) => {
      // Still counted as pending inside its own onSuccess: 1 means no later pick is on its way.
      if (queryClient.isMutating({ mutationKey: SLEEP_UPDATE_KEY }) <= 1) queryClient.setQueryData(['sleep'], data);
    },
  });
}
