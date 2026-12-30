/**
 * Studio's reads: the one state (C5) and the comment threads re-read when its cheap rev changes, a screen card's page, a
 * master's specimen and the themes, each cached by the state's rev so a token or master edit
 * redraws everything once.
 */
import { useCallback, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi, useVault } from '../../context/VaultContext';
import type { DesignStateDto, DeviceSize, PagePayload, Specimen, ThemesView } from './designModel';

export const designKey = (vault: string | null) => ['design', vault ?? ''] as const;

export function useDesignState() {
  const api = useApi();
  const { vault } = useVault();
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: [...designKey(vault), 'state'],
    queryFn: () => api.get<DesignStateDto>('/design/state'),
    staleTime: Infinity,
    ...KEYED,
    // A failed first read tries again by itself.
    refetchInterval: (q) => (q.state.status === 'error' ? 15_000 : false),
  });
  // No 2.5 s `/design/rev` poll any more (C4): the state derives from the whiteboards, so the
  // change hub re-reads it when the project's `whiteboards` kind moves (a role board, its role
  // or its comments; the open comment thread is a `whiteboards` query too). A new rev is a new
  // key for the drawn pages below, so only what changed is fetched again.
  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: designKey(vault) }), [qc, vault]);
  return { ...query, refresh };
}

/**
 * A query keyed by the state's rev changes only with the rev: the app's 15 s poll and its focus
 * refetch would fetch every drawn page again and again (owner, 2026-12-09: "scrollda re-load").
 */
const KEYED = { refetchInterval: false, refetchOnWindowFocus: false } as const;

/** A card's page, keyed by the state's rev (a change anywhere redraws it once). `version`: as that
 *  kept version of its screen drew it, with today's design system. */
export function useCardPage(board: string | null, card: string | null, rev: string | undefined, version?: number) {
  const api = useApi();
  const { vault } = useVault();
  return useQuery({
    queryKey: [...designKey(vault), 'page', board, card, rev, version ?? null],
    queryFn: () => api.get<PagePayload>(`/design/page/${encodeURIComponent(board!)}/${encodeURIComponent(card!)}${version ? `?version=${version}` : ''}`),
    enabled: !!board && !!card && !!rev,
    staleTime: Infinity,
    ...KEYED,
    placeholderData: (prev) => prev,
  });
}

/** How long a screen stands in front of him before it counts as seen. */
export const SEEN_MS = 1000;

/**
 * A screen he looks at is recorded as seen, once per look (design-changes.ts): what an agent shows
 * next is what changed since. A look begins when the screen comes in front of him: opened, stepped
 * to, or shown again (`shown`, what the agent's card says of it). A redraw under a card left open
 * is not one: that edit is still Changed when the agent shows it.
 */
export function useSeen(flow: string, key: string | null, size: DeviceSize, shown: string, on: boolean) {
  const api = useApi();
  useEffect(() => {
    if (!on || !key) return undefined;
    let timer: number | undefined;
    const begin = () => {
      window.clearTimeout(timer);
      if (document.visibilityState !== 'visible') return;
      timer = window.setTimeout(() => {
        document.removeEventListener('visibilitychange', begin);
        // Not recorded (offline): it only shows as new or changed once more.
        void api.post('/design/seen', { flow, key, size }).catch(() => undefined);
      }, SEEN_MS);
    };
    // Shown while he was away: the look begins when he is back.
    document.addEventListener('visibilitychange', begin);
    begin();
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', begin); };
  }, [api, flow, key, size, shown, on]);
}

export function useSpecimen(master: string | null, theme: string | null, rev: string | undefined) {
  const api = useApi();
  const { vault } = useVault();
  return useQuery({
    queryKey: [...designKey(vault), 'specimen', master, theme, rev],
    queryFn: () => api.get<Specimen>(`/design/specimen/${encodeURIComponent(master!)}${theme ? `?theme=${encodeURIComponent(theme)}` : ''}`),
    enabled: !!master && !!rev,
    staleTime: Infinity,
    ...KEYED,
  });
}

export function useThemes(rev: string | undefined) {
  const api = useApi();
  const { vault } = useVault();
  return useQuery({
    queryKey: [...designKey(vault), 'themes', rev],
    queryFn: () => api.get<ThemesView>('/design/themes'),
    enabled: !!rev,
    staleTime: Infinity,
    ...KEYED,
  });
}
