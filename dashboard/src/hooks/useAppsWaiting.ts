import { useQuery } from '@tanstack/react-query';
import { useApi } from '../context/VaultContext';
import { isDesktop } from '../lib/desktop';
import { isPhoneSurface } from '../lib/phoneSurface';

/** `GET /api/apps/shared/waiting` (app-ux-genel K1): what waits for this GitHub account. */
export interface AppsWaiting { known: number; unknown: number; notInstalled: number; signedIn?: boolean }
export const APPS_WAITING_KEY = 'apps-waiting';
/** Invitations are per GitHub account, never per project (apps-tek-yer C8): one count, one key. */
export const APPS_WAITING_QUERY = [APPS_WAITING_KEY, 'mac'] as const;
/** GET /api/apps lists every app on this Mac, whichever window asks (apps-tek-yer C2): one cache. */
export const APPS_LIST_KEY = ['apps', 'mac'] as const;

/**
 * The Apps row's dot: something from a person this account works with waits (an invitation or a
 * shared app not installed here). Asked when the window opens and again when Apps opens (the page
 * invalidates this key); an invitation from an unknown GitHub account never counts (S2); a failed
 * check counts nothing.
 */
export function useAppsWaiting(): number {
  const api = useApi();
  const { data } = useQuery({
    queryKey: APPS_WAITING_QUERY,
    queryFn: () => api.get<AppsWaiting>('/apps/shared/waiting'),
    enabled: typeof window !== 'undefined' && isDesktop() && !isPhoneSurface(),
    staleTime: Infinity,
    retry: false,
  });
  return data ? data.known + data.notInstalled : 0;
}
