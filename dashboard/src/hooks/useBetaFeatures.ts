import { useQuery } from '@tanstack/react-query';
import { useApi } from '../context/VaultContext';

export const BETA_FEATURES_KEY = ['launcher-beta-features'];

/**
 * Whether this Mac shows the beta-only surfaces (stable cut 2026-12-21): its update channel record
 * says Beta (Settings › This machine › Beta). The server's own beta-only routes read the same switch
 * (`betaFeaturesOn`, src/lib/update-channel.ts). Unknown (loading, an older server) = off.
 */
export function useBetaFeatures(): boolean {
  const api = useApi();
  const { data } = useQuery({
    queryKey: BETA_FEATURES_KEY,
    queryFn: () => api.get<{ on: boolean }>('/launcher/beta-features'),
    staleTime: 60_000,
  });
  return data?.on === true;
}
