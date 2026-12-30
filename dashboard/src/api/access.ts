import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../context/VaultContext';
import { isDesktop } from '../lib/desktop';
import { pollMs } from '../lib/windowActivity';
import { widens } from '../lib/accessRules';
import type { PersonStatus, LineSource, AccessScope, AccessLine, AccessPerson, AccessPeople, ListedTool, ServerTools, CardChoice, AccessCardView, AccessChange, DomainId, GrantId, DomainState, DomainEntry, AccessTeam } from '../lib/accessRules';

/**
 * People & permissions (slack-izin-profili C2, C4): every route the window calls, in ONE place.
 * Reads are the page's own (vault-scoped, `?scope=global` for a global AI Team member's people);
 * a change that lets more be shared and a card answer go with the owner key (`ownerPost`), a
 * change that narrows with the page's own headers. Shapes mirror `src/lib/access/profiles.ts`
 * and `src/server/routes/access.ts` (kept here, the dashboard does not compile server modules).
 */

export { widens };
export type { PersonStatus, LineSource, AccessScope, AccessLine, AccessPerson, AccessPeople, ListedTool, ServerTools, CardChoice, AccessCardView, AccessChange, DomainId, GrantId, DomainState, DomainEntry, AccessTeam };

const q = (scope: AccessScope) => (scope === 'global' ? '?scope=global' : '');

export function accessRoutes(api: ReturnType<typeof useApi>) {
  return {
    people: (scope: AccessScope) => api.get<AccessPeople>(`/access${q(scope)}`),
    tools: (fresh = false) => api.get<{ servers: ServerTools[] }>(`/access/mcp-tools${fresh ? '?fresh=1' : ''}`),
    change: (scope: AccessScope, c: AccessChange, owner: boolean) =>
      owner ? api.ownerPost<{ ok: true }>(`/access/change${q(scope)}`, c) : api.post<{ ok: true }>(`/access/change${q(scope)}`, c),
    cards: () => api.get<{ cards: AccessCardView[] }>('/access/cards'),
    // The lists as THIS card showed them: a lasting choice saves what he read on it, nothing newer.
    answer: (card: AccessCardView, choice: CardChoice, text?: string) =>
      api.ownerPost<{ ok: true; label?: string }>(`/access/cards/${encodeURIComponent(card.id)}${q(card.scope)}`, { choice, grants: card.grants, refuses: card.refuses, job: !!card.job, ...(text !== undefined ? { text } : {}) }),
  };
}

export const ACCESS_KEY = ['access'] as const;

export function useAccessPeople(scope: AccessScope) {
  const api = useApi();
  return useQuery({
    queryKey: [...ACCESS_KEY, 'people', scope],
    queryFn: () => accessRoutes(api).people(scope),
    retry: 0,
    enabled: isDesktop(),
    // A new person can write while the page is open.
    refetchInterval: () => pollMs(5_000),
  });
}

export function useAccessTools() {
  const api = useApi();
  return useQuery({
    queryKey: [...ACCESS_KEY, 'tools'],
    queryFn: () => accessRoutes(api).tools(),
    retry: 0,
    enabled: isDesktop(),
    staleTime: 60_000,
  });
}

/** The open cards for the Mac's Waiting on you (polled: a person can write any time). */
export function useAccessCards(enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: [...ACCESS_KEY, 'cards'],
    queryFn: () => accessRoutes(api).cards(),
    retry: 0,
    enabled: enabled && isDesktop(),
    refetchInterval: () => pollMs(5_000),
  });
}

/** Refetches the page's reads; awaited by a change so its controls stay busy until the new
 *  state is on screen (a second click never builds on the copy from before the first). */
export function useInvalidateAccess(): () => Promise<void> {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ACCESS_KEY }).catch(() => undefined);
}
