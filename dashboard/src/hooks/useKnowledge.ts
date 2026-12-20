import { useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../context/VaultContext';
import { slugPath } from '../lib/knowledgeUrl';

export interface KnowledgeEntry {
  slug: string;
  name: string;
  description: string;
  tags: string[];
  date: string;
  pinned: boolean;
  content: string;
  /** File last-modified time (ms epoch). Drives mtime-gated live refresh of the open doc. */
  mtime: number;
  /** Frontmatter `type` (e.g. 'feature' for PRDs under features/). */
  type?: string;
  /** Frontmatter `status` — feature PRDs carry planning/active/…/shipped. */
  status?: string;
  /** Detail only (GET /knowledge/:slug, C2): the body after the frontmatter, the file's content rev, and whether the app may edit it (diagram pages may not). */
  body?: string;
  rev?: string;
  readOnly?: boolean;
  /** Memory V2: the event paths this file reaches the agent on (`paths:` frontmatter; [] = none). */
  paths?: string[];
}

/**
 * One page as the LIST returns it (plan yeniden-indirme-kok C3): no body. `excerpt` is the
 * body's first 200 characters, `diagram` the server's own diagram-page verdict. The body comes
 * only from the detail query, or from {@link useKnowledgeFullText} while a search is typed.
 */
export type KnowledgeListEntry = Omit<KnowledgeEntry, 'content'> & { content?: string; excerpt?: string; diagram?: boolean };

interface KnowledgeListResponse {
  entries: KnowledgeListEntry[];
}

interface KnowledgeResponse {
  entry: KnowledgeEntry;
}

export function useKnowledgeList() {
  const api = useApi();
  return useQuery({
    queryKey: ['knowledge'],
    queryFn: () => api.get<KnowledgeListResponse>('/knowledge'),
    select: (data) => data.entries,
  });
}

/**
 * Every page WITH its body (`?full=1`), for full-text search only: fetched while `enabled` (a
 * search is typed), refreshed by the hub when knowledge moves, dropped a minute after the
 * search closes.
 */
export function useKnowledgeFullText(enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: ['knowledge-full'],
    queryFn: () => api.get<{ entries: KnowledgeEntry[] }>('/knowledge?full=1'),
    select: (data) => data.entries,
    enabled,
    gcTime: 60_000,
  });
}

export function useKnowledge(slug: string) {
  const api = useApi();
  return useQuery({
    queryKey: ['knowledge', slug],
    queryFn: () => api.get<KnowledgeResponse>(`/knowledge/${slugPath(slug)}`),
    select: (data) => data.entry,
    enabled: !!slug,
    // The open document must NOT ride the global 15s poll: re-fetching its body
    // would re-export the Excalidraw board mid-interaction (a visible "reload").
    // The list still polls; reopen or the header refresh button pulls fresh content.
    staleTime: Infinity,
    refetchInterval: false,
  });
}

/** fileId (sha1) → resolved image data URL, for an Excalidraw board's embedded images. */
export type KnowledgeAssetFiles = Record<string, { mimeType: string; dataURL: string }>;

interface KnowledgeAssetsResponse {
  files: KnowledgeAssetFiles;
}

/**
 * Resolve an Excalidraw board's embedded images (Obsidian stores them as external
 * wikilinks, not base64 in the scene). Fetched once at near-lossless quality and
 * kept: `staleTime: Infinity` + no interval means the base64 payload does NOT ride
 * the global 15s refetch — images only change when the board is reopened.
 */
export function useKnowledgeAssets(slug: string, enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: ['knowledge-assets', slug],
    queryFn: () => api.get<KnowledgeAssetsResponse>(`/knowledge-assets/${slugPath(slug)}`),
    select: (data) => data.files,
    enabled: enabled && !!slug,
    staleTime: Infinity,
    refetchInterval: false,
    refetchOnWindowFocus: false,
  });
}

/**
 * Live-refresh the open knowledge doc when its file changes on disk.
 *
 * The detail + assets queries deliberately opt out of the global 15s poll
 * (`staleTime: Infinity`) so an open Excalidraw board never re-exports mid-pan.
 * That left them stale until restart. This watches the file's `mtime` — which
 * DOES ride the polled list — and refetches the open doc + its assets only when
 * the on-disk version is newer than what's rendered. So the board reloads only
 * on a genuine change (the moment you actually want it), never on a blind tick.
 *
 * Pass the freshest list `mtime` (from the polled list) and the rendered doc's
 * `mtime` (from the detail query); a no-op when either is missing or unchanged.
 */
export function useKnowledgeLiveRefresh(
  slug: string | null,
  listMtime: number | undefined,
  detailMtime: number | undefined,
): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!slug || listMtime === undefined || detailMtime === undefined) return;
    if (listMtime <= detailMtime) return;
    queryClient.invalidateQueries({ queryKey: ['knowledge', slug] });
    queryClient.invalidateQueries({ queryKey: ['knowledge-assets', slug] });
  }, [slug, listMtime, detailMtime, queryClient]);
}

export function useToggleKnowledgePin() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: ({ slug, pinned }: { slug: string; pinned: boolean }) =>
      api.patch<KnowledgeResponse>(`/knowledge/${slugPath(slug)}`, { pinned }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['knowledge'] });
    },
  });
}

/* ── The notebook's writes (knowledge-jakob W2, contracts C3-C6, C10) ── */

/** C4: pin, rename, summary, tags. The answer carries the new `rev` and `body`. */
export interface KnowledgePatch { pinned?: boolean; name?: string; description?: string; tags?: string[] }

export function usePatchKnowledge() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: ({ slug, patch }: { slug: string; patch: KnowledgePatch }) =>
      api.patch<KnowledgeResponse>(`/knowledge/${slugPath(slug)}`, patch),
    onSuccess: (res, { slug }) => {
      queryClient.setQueryData(['knowledge', slug], res);
      queryClient.invalidateQueries({ queryKey: ['knowledge'], exact: true });
    },
  });
}

/** C5: a new page in `folder` ('' = the root). The slug comes back from the server. */
export function useCreateKnowledge() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (req: { folder: string; name: string; body?: string; id?: string }) =>
      api.post<KnowledgeResponse>('/knowledge', { folder: req.folder, name: req.name, body: req.body ?? '', ...(req.id ? { id: req.id } : {}) }),
    onSuccess: (res) => {
      queryClient.setQueryData(['knowledge', res.entry.slug], res);
      queryClient.invalidateQueries({ queryKey: ['knowledge'], exact: true });
    },
  });
}

export interface KnowledgeTrashEntry { id: string; slug: string; name: string; deletedAt: string }

/** C6: move a page into the local trash; the answer's id restores it. */
export function useTrashKnowledge() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (slug: string) => api.del<{ id: string }>(`/knowledge/${slugPath(slug)}`),
    onSuccess: (_res, slug) => {
      queryClient.removeQueries({ queryKey: ['knowledge', slug], exact: true });
      queryClient.invalidateQueries({ queryKey: ['knowledge'], exact: true });
      queryClient.invalidateQueries({ queryKey: ['knowledge-trash'] });
    },
  });
}

export function useRestoreKnowledge() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (id: string) => api.post<{ slug: string }>(`/knowledge/trash/${encodeURIComponent(id)}/restore`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['knowledge'], exact: true });
      queryClient.invalidateQueries({ queryKey: ['knowledge-trash'] });
    },
  });
}

export function useKnowledgeTrash() {
  const api = useApi();
  return useQuery({
    queryKey: ['knowledge-trash'],
    queryFn: () => api.get<{ entries: KnowledgeTrashEntry[] }>('/knowledge/trash'),
    select: (d) => d.entries,
    refetchInterval: false,
  });
}

/** C6: move to an existing folder ('' = Pages); inbound [[links]] are rewritten. */
export function useMoveKnowledge() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: ({ slug, folder }: { slug: string; folder: string }) =>
      api.post<{ slug: string; rewritten: number }>(`/knowledge/${slugPath(slug)}/move`, { folder }),
    onSuccess: (_res, { slug }) => {
      queryClient.removeQueries({ queryKey: ['knowledge', slug], exact: true });
      queryClient.invalidateQueries({ queryKey: ['knowledge'] });
    },
  });
}

export interface KnowledgeBacklink { kind: 'page' | 'feature' | 'task' | 'board'; slug: string; name: string; status?: string }

/** C10: what links here (pages, features, tasks with status, boards). */
export function useKnowledgeBacklinks(slug: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: ['knowledge-backlinks', slug],
    queryFn: () => api.get<{ links: KnowledgeBacklink[] }>(`/knowledge/${slugPath(slug ?? '')}/backlinks`),
    select: (d) => d.links,
    enabled: !!slug,
    refetchInterval: false,
  });
}
