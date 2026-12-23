/**
 * Studio's reads and the owner's writes (plan studio-video C7, C8): the Library, one asset, its
 * cost cards. The server sends each state's words and buttons (C8); this file only carries them.
 * Every write is the owner's own click: `api.ownerPost` (owner key), refused 403 for anything else.
 */
import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi, useVault } from '../../../context/VaultContext';
import type { ApiClient } from '../../../api/client';
import { revealPath } from '../../../lib/reveal';

export type LibraryKind = 'all' | 'screen' | 'image' | 'video';
export type AssetKind = 'image' | 'video';

export interface ViewButton {
  action: 'new' | 'add-existing' | 'render' | 'ask-claude' | 'copy-fix' | 'clear-search' | 'open-generate' | 'set-key' | 'retry' | 'change';
  label: string;
  primary?: boolean;
}
export interface ViewCopy { state: string; title: string; body: string; buttons: ViewButton[] }

export interface LibraryItem {
  kind: 'screen' | 'image' | 'video';
  slug: string;
  screen?: { flow: string; key: string };
  title: string;
  thumb: string | null;
  when: string;
  openComments: number;
  version: number | null;
  problem?: string;
  /** The folders an asset is filed in (a screen sits in its design instead). */
  folders?: string[];
}

export interface LibraryState {
  view: 'empty' | 'empty-kind' | 'results' | 'no-results';
  copy: ViewCopy;
  query: string;
  kind: LibraryKind;
  counts: { all: number; screen: number; image: number; video: number };
  groups: { label: string; items: LibraryItem[] }[];
  /** Every asset folder with how many assets sit in it. */
  folders?: { name: string; count: number }[];
  phone: string | null;
}

export interface Region { x: number; y: number; w: number; h: number }

export interface VersionRow {
  n: number;
  state: string;
  at: string;
  from?: string;
  by?: 'owner' | 'agent';
  render?: 'preview' | 'export';
  file?: string;
  prompt?: string;
  model?: string;
  usd?: number;
  /** The comments it answers (the first alone on older versions). */
  comment?: string;
  comments?: string[];
  region?: Region;
  size?: [number, number];
  durationMs?: number;
  url: string;
  poster: string | null;
}

export interface Layer {
  id: string;
  kind: 'video' | 'image' | 'text' | 'audio';
  name: string;
  from: number;
  dur: number;
  src?: string;
  trim?: number;
  text?: string;
  volume?: number;
  muted?: boolean;
  hidden?: boolean;
  gen?: string;
  role?: string;
}
export interface Timeline {
  version: 1;
  drives: boolean;
  unmappedAudio?: boolean;
  fps: number;
  size: [number, number];
  durationInFrames: number;
  layers: Layer[];
}
export interface LayerState {
  view: 'no-map' | 'read-only' | 'writable' | 'map-problem';
  copy: ViewCopy;
  timeline?: Timeline;
  audio?: Record<string, string>;
}

export interface RenderJob { n: number; kind: 'preview' | 'export'; progress: number; state: 'running' | 'failed' | 'done'; error?: string }

export interface AssetState {
  slug: string;
  title: string;
  kind: AssetKind;
  view: 'problem' | 'no-version' | 'rendering' | 'failed' | 'ready';
  copy: ViewCopy;
  asset: { kind?: AssetKind; home?: 'local' | 'repo'; size?: [number, number]; tags?: string[]; folders?: string[]; movedTo?: string; problem?: string; fix?: string };
  project?: { path: string; composition: string };
  /** The version shown by default: the pinned one, else the newest. */
  current?: number | null;
  versions: VersionRow[];
  failed: { n: number; error?: string }[];
  job: RenderJob | null;
  canRender: boolean;
  openComments: number;
  layers: LayerState | null;
  phone: string | null;
  /** C7 studio-yapi: the design screen this image moved to (opening it opens the screen). */
  moved?: { flow: string; key: string };
}

export interface ModelRow {
  id: string;
  kind: string;
  label: string;
  output: string;
  params: Record<string, unknown>;
  refsMin?: number;
  refsMax?: number;
  note: string | null;
}

export interface Card {
  id: string;
  state: 'proposed' | 'running' | 'done' | 'failed' | 'dismissed';
  by: 'owner' | 'agent';
  target: 'new-version' | 'new-asset' | 'layer';
  layer?: string;
  model: { id: string; label: string; kind: string };
  params: Record<string, string | number>;
  prompt: string;
  refs: { ref: string; url: string }[];
  region?: Region;
  comment?: string;
  on?: number;
  price: { unit: number; qty: number; qtyLabel: string; unitLabel?: string; total: number; worst: number; asOf: string; cheaper: { id: string; label: string; total: number } | null };
  uploads: string;
  uploadCount: number;
  shown: string;
  result?: { file: string; version?: number; asset?: string; layer?: string };
  error?: string;
  invalid?: string;
  /** The card's state in words, from the server's C8 table. */
  copy: ViewCopy;
}

/** A server media URL with this window's project on it: an `<img>`/`<video>` sends no headers. */
export function mediaUrl(vault: string | null | undefined, url: string): string {
  if (!vault) return url;
  return `${url}${url.includes('?') ? '&' : '?'}vault=${encodeURIComponent(vault)}`;
}

export const studioKey = (vault: string | null) => ['studio', vault ?? ''] as const;

export function useLibrary(q: string, kind: LibraryKind, folder: string | null = null) {
  const api = useApi();
  const { vault } = useVault();
  return useQuery({
    queryKey: [...studioKey(vault), 'library', q, kind, folder ?? ''],
    queryFn: () => api.get<LibraryState>(`/studio/library?q=${encodeURIComponent(q)}&kind=${kind}${folder ? `&folder=${encodeURIComponent(folder)}` : ''}`),
    placeholderData: (prev) => prev,
  });
}

/** Show an asset's file (the version asked for, else the one shown) in the file manager. Resolves to a line to show when it did not go. */
export async function revealAssetFile(api: ApiClient, slug: string, n?: number | null): Promise<string | null> {
  try {
    const r = await api.get<{ path: string }>(`/studio/assets/${encodeURIComponent(slug)}/path${n ? `?n=${n}` : ''}`);
    return await revealPath(api, r.path, 'reveal');
  } catch (e) {
    return (e as Error).message || 'the file could not be found';
  }
}

export function useAsset(slug: string, enabled = true) {
  const api = useApi();
  const { vault, isActive } = useVault();
  return useQuery({
    queryKey: [...studioKey(vault), 'asset', slug],
    queryFn: () => api.get<AssetState>(`/studio/assets/${encodeURIComponent(slug)}`),
    enabled: enabled && slug !== '',
    // A render in progress: its progress line moves, and the new version opens when it is done.
    // A version Claude adds (a render from the CLI, a fix) shows up without a reload: the change
    // hub re-reads it when the project's `studio` kind moves (C4), no 5 s timer.
    // A project in the background does not poll.
    refetchInterval: (q) => (isActive && q.state.data?.view === 'rendering' ? 1500 : false),
  });
}

/** Re-read every Studio answer of this project (after a write: a version, a card, a layer). */
export function useStudioRefresh() {
  const qc = useQueryClient();
  const { vault } = useVault();
  return useCallback(() => qc.invalidateQueries({ queryKey: studioKey(vault) }), [qc, vault]);
}

/** The asset's title, folders and the screen it moved to (one read, the same query as the page's). */
export function useAssetInfo(slug: string | null): { title: string; folders: string[]; moved: { flow: string; key: string } | null } | null {
  const api = useApi();
  const { vault } = useVault();
  const q = useQuery({
    queryKey: [...studioKey(vault), 'asset', slug ?? ''],
    queryFn: () => api.get<AssetState>(`/studio/assets/${encodeURIComponent(slug ?? '')}`),
    enabled: !!slug,
  });
  if (!slug || !q.data) return null;
  return { title: q.data.title, folders: q.data.asset.folders ?? [], moved: q.data.moved ?? null };
}

