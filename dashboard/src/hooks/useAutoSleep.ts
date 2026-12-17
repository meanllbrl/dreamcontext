import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../context/VaultContext';
import { pollMs } from '../lib/windowActivity';

/**
 * useAutoSleep — this machine's background-consolidation switch, its trigger score and its job.
 *
 * MACHINE-LOCAL, unlike everything else in Settings › Sleep: it lives in
 * `.brain-local.json`, never `.config.json`. On by default (D8): no setting means on at 100.
 */

/** The score that starts a sleep when nothing is set (mirrors DEFAULT_SLEEP_TRIGGER in setup-config.ts). */
export const DEFAULT_SLEEP_TRIGGER = 100;
export type AutoSleepTrigger = number;
export type AutoSleepJobStatus = 'running' | 'ok' | 'failed' | 'timeout' | 'cancelled' | 'aborted';

export interface AutoSleepJob {
  pid: number;
  pgid: number;
  startedAt: string;
  status: AutoSleepJobStatus;
  heartbeatAt?: string;
  summary?: string | null;
  error?: string | null;
  finishedAt?: string | null;
}

export interface AutoSleepState {
  enabled: boolean;
  /** The score that starts a sleep. */
  trigger: AutoSleepTrigger;
  /** The local setting could not be read, so it counts as off until it is written again. */
  unreadable?: boolean;
  /** Always false: there is no approval to go stale any more (kept for older servers). */
  consentStale?: boolean;
  job: AutoSleepJob | null;
  /** The recorded job's pid is actually alive right now. */
  jobLive: boolean;
}

/**
 * Memory V1 (plan hafiza-v2-ayar): 8a99127b4's shape of the same route on a V1 project. Off by
 * default, a debt LEVEL as the trigger, and an approval that goes stale when the settings change.
 */
export type AutoSleepTriggerV1 = 'must-sleep' | 'sleepy';

export interface AutoSleepStateV1 {
  enabled: boolean;
  trigger: AutoSleepTriggerV1;
  approvedAt: string | null;
  /**
   * Enabled, but PAUSED: the settings changed since they were approved. Reported
   * separately from `enabled` because the two look identical from the toggle
   * alone, and "it says ON but nothing runs" is the worst state to be quiet about.
   */
  consentStale: boolean;
  job: AutoSleepJob | null;
  /** The recorded job's pid is actually alive right now. */
  jobLive: boolean;
}

/** Poll while a job could be running — the automation-job card cadence. */
const POLL_MS = 10_000;

/** The same query as {@link useAutoSleep}, typed as a V1 project's server answers it. */
export function useAutoSleepV1() {
  const api = useApi();
  return useQuery({
    queryKey: ['sleep-auto'],
    queryFn: () => api.get<AutoSleepStateV1>('/sleep/auto'),
    refetchInterval: (query) => (query.state.data?.jobLive ? pollMs(POLL_MS) : false),
  });
}

/** 8a99127b4's `useSetAutoSleep`: the V1 body (a level trigger). */
export function useSetAutoSleepV1() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { enabled: boolean; trigger?: AutoSleepTriggerV1 }) =>
      api.put<AutoSleepStateV1>('/sleep/auto', body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sleep-auto'] });
      // Turning it on silences every sleep directive, so the tracker's own view
      // of "should I offer a sleep?" changes with it.
      qc.invalidateQueries({ queryKey: ['sleep'] });
    },
  });
}

export function useAutoSleep() {
  const api = useApi();
  return useQuery({
    queryKey: ['sleep-auto'],
    queryFn: () => api.get<AutoSleepState>('/sleep/auto'),
    refetchInterval: (query) => (query.state.data?.jobLive ? pollMs(POLL_MS) : false),
  });
}

export function useSetAutoSleep() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { enabled: boolean; trigger?: AutoSleepTrigger }) =>
      api.put<AutoSleepState>('/sleep/auto', body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sleep-auto'] });
      // The trigger is the bar's maximum, so the tracker re-reads it.
      qc.invalidateQueries({ queryKey: ['sleep'] });
    },
  });
}

export function useCancelAutoSleep() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<{ cancelled: boolean }>('/sleep/auto/cancel', {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sleep-auto'] }),
  });
}
