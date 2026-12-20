import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../context/VaultContext';

export interface Version {
  id: string;
  version: string;
  date: string;
  summary: string;
  status: 'planning' | 'released';
  breaking: boolean;
  features: string[];
  tasks: string[];
}

interface ReleaseResponse {
  release: Version;
}

/**
 * The version pickers read `/releases/names` (plan yeniden-indirme-kok C3): each release's
 * version, status, summary and date, without its feature and task lists (RELEASES.json ran to
 * 360 KB on a long-lived brain). The rows keep the `Version` shape with those lists empty.
 */
interface ReleaseNamesResponse {
  active: string | null;
  releases: Array<{ version: string; name: string; status: Version['status']; summary: string; date: string }>;
}

const toVersion = (r: ReleaseNamesResponse['releases'][number]): Version => ({
  id: r.version, version: r.version, date: r.date, summary: r.summary,
  status: r.status ?? 'released', breaking: false, features: [], tasks: [],
});

export function useVersions() {
  const api = useApi();
  return useQuery({
    queryKey: ['releases', 'names'],
    queryFn: () => api.get<ReleaseNamesResponse>('/releases/names'),
    select: (data) => data.releases.map(toVersion),
  });
}

export function usePlanningVersions() {
  const api = useApi();
  return useQuery({
    queryKey: ['releases', 'names'],
    queryFn: () => api.get<ReleaseNamesResponse>('/releases/names'),
    select: (data) => data.releases.map(toVersion).filter((e) => e.status === 'planning'),
  });
}

export function useCreateVersion() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (input: { version: string; summary?: string }) =>
      api.post<ReleaseResponse>('/releases', { ...input, status: 'planning' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['releases'] });
    },
  });
}

export function useUpdateVersion() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: ({ version, updates }: { version: string; updates: { status?: string; summary?: string } }) =>
      api.patch<ReleaseResponse>(`/releases/${encodeURIComponent(version)}`, updates),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['releases'] });
    },
  });
}

/**
 * Rename a version. Works for both a registered RELEASES.json entry and an
 * unregistered "ghost" (a version string only present on tasks). The server
 * re-points every task carrying the old name, so the tasks list is invalidated
 * too. Passing a `to` that collides with another version rejects (409).
 */
export function useRenameVersion() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: ({ from, to }: { from: string; to: string }) =>
      api.patch<ReleaseResponse>(`/releases/${encodeURIComponent(from)}`, { version: to }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['releases'] });
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
}

interface DeleteVersionResponse {
  deleted: boolean;
  version: string;
  wasRegistered: boolean;
  tasksCleared: number;
}

/**
 * Delete a version. Removes the RELEASES.json entry (if any) and clears the
 * `version` field on every task that pointed at it — tasks are kept, never
 * deleted. Works on unregistered ghosts too (just clears the tasks).
 */
export function useDeleteVersion() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (version: string) =>
      api.del<DeleteVersionResponse>(`/releases/${encodeURIComponent(version)}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['releases'] });
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
}

interface ActiveVersionResponse {
  active: string | null;
}

/** The active planning version ("current sprint"), or null if none is set. */
export function useActiveVersion() {
  const api = useApi();
  return useQuery({
    queryKey: ['releases', 'active'],
    queryFn: () => api.get<ActiveVersionResponse>('/releases/active'),
    select: (data) => data.active,
  });
}

/**
 * Set or clear the active planning version. Passing a version that has no
 * RELEASES.json entry lazily creates a planning entry server-side; passing null
 * clears the active version. Invalidating ['releases'] also refreshes
 * ['releases','active'] (prefix match).
 */
export function useSetActiveVersion() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: (version: string | null) =>
      api.put<ActiveVersionResponse>('/releases/active', { version }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['releases'] });
    },
  });
}

/**
 * Mark a version "completed" (released). If the version already exists in
 * RELEASES.json it is promoted via PATCH; an unregistered sprint name is created
 * directly as released. The release date defaults to today server-side.
 */
export function useCompleteVersion() {
  const queryClient = useQueryClient();
  const api = useApi();
  return useMutation({
    mutationFn: ({ version, exists }: { version: string; exists: boolean }) =>
      exists
        ? api.patch<ReleaseResponse>(`/releases/${encodeURIComponent(version)}`, { status: 'released' })
        : api.post<ReleaseResponse>('/releases', { version, status: 'released' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['releases'] });
    },
  });
}
