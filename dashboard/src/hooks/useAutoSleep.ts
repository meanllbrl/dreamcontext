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

/** Poll while a job could be running — the automation-job card cadence. */
const POLL_MS = 10_000;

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
