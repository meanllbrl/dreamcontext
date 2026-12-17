import { useQuery } from '@tanstack/react-query';
import { useApi } from '../context/VaultContext';
import { pollMs } from '../lib/windowActivity';

/**
 * useMemoryVersion — which memory this project runs (V1 today's, V2 the new one) and where a move
 * from Settings stands (plan hafiza-v2-ayar, C5/C9). Mirrors `MemoryVersionPayload` in
 * src/lib/memory-version.ts; the sleep pages pick their V1 or V2 face from `version`.
 */

export type MemoryPhase = 'v1' | 'moving' | 'done' | 'failed';

export interface MemoryV2Report {
  press: string;
  at: string;
  by: string;
  tagged: number;
  leftForSleep: number;
  run?: string;
  backupDir: string;
  backupBytes: number;
  recordsBefore: number;
  warnings?: string[];
}

export interface MemoryVersionPayload {
  version: 1 | 2;
  since?: string;
  by?: string;
  requires?: string;
  problem?: 'malformed' | 'symlink' | 'not-a-file';
  phase: MemoryPhase;
  press?: string;
  error?: { code: string; message: string };
  report?: MemoryV2Report;
  session?: 'super' | 'app' | 'none';
  prompt?: string;
  ownVersion: string;
  requiresNewer: boolean;
}

/** While a move runs the card follows it every second. */
const MOVING_POLL_MS = 1_000;

export const MEMORY_VERSION_KEY = ['memory-version'] as const;

export function useMemoryVersion() {
  const api = useApi();
  return useQuery({
    queryKey: MEMORY_VERSION_KEY,
    queryFn: () => api.get<MemoryVersionPayload>('/memory/version'),
    refetchInterval: (query) => (query.state.data?.phase === 'moving' ? pollMs(MOVING_POLL_MS) : false),
  });
}
