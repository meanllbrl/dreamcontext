/**
 * Studio's reads: the one state (C5) and the comment threads re-read when its cheap rev changes, a screen card's page, a
 * master's specimen and the themes, each cached by the state's rev so a token or master edit
 * redraws everything once.
 */
import { useCallback, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi, useVault } from '../../context/VaultContext';
import type { DesignStateDto, PagePayload, Specimen, ThemesView } from './designModel';

const REV_POLL_MS = 2500;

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
    // The rev poll starts only once a state arrived: a failed first read tries again by itself.
    refetchInterval: (q) => (q.state.status === 'error' ? 15_000 : false),
  });
  const rev = query.data?.rev;
  // The cheap signal: a role board, its role or its comments changed → read the state again.
  useEffect(() => {
    if (!rev) return undefined;
    let live = true;
    const id = window.setInterval(() => {
      void api.get<{ rev: string }>('/design/rev').then((r) => {
        if (!live || r.rev === rev) return;
        void qc.invalidateQueries({ queryKey: designKey(vault) });
        // The rev covers the role boards' comments too: the open thread re-reads (a reply, another window).
        void qc.invalidateQueries({ queryKey: ['whiteboards', 'comments'] });
      }).catch(() => {});
    }, REV_POLL_MS);
    return () => { live = false; window.clearInterval(id); };
  }, [api, qc, vault, rev]);
  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: designKey(vault) }), [qc, vault]);
  return { ...query, refresh };
}

/**
 * A query keyed by the state's rev changes only with the rev: the app's 15 s poll and its focus
 * refetch would fetch every drawn page again and again (owner, 2026-12-09: "scrollda re-load").
 */
const KEYED = { refetchInterval: false, refetchOnWindowFocus: false } as const;

/** A card's page, keyed by the state's rev (a change anywhere redraws it once). */
export function useCardPage(board: string | null, card: string | null, rev: string | undefined) {
  const api = useApi();
  const { vault } = useVault();
  return useQuery({
    queryKey: [...designKey(vault), 'page', board, card, rev],
    queryFn: () => api.get<PagePayload>(`/design/page/${encodeURIComponent(board!)}/${encodeURIComponent(card!)}`),
    enabled: !!board && !!card && !!rev,
    staleTime: Infinity,
    ...KEYED,
    placeholderData: (prev) => prev,
  });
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
