import { useMemo } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useApi, useVault } from '../context/VaultContext';
import { pollMs } from '../lib/windowActivity';
import type { ApiClient } from '../api/client';
import type { LibraryState } from '../lib/whiteboardDesign';
import type { BoardLibraries } from '../components/whiteboard/boardDesign';
import {
  DESIGN_USERS_KEY, libraryDesignKey, libraryRecordOf, unreachableRecord, type DesignAnswer, type DesignUsers, type LibraryRecord,
} from './boardLibraryRecords';

export {
  fillLibraryCounts, focusMasterOnOpen, libraryDesignKey, libraryTrashId, syncLibraryRevs, takeMasterFocus, usersCount,
  type DesignUser, type DesignUsers, type LibraryRecord,
} from './boardLibraryRecords';

/** The hooks of design libraries (L8); the records, keys and poll sync are in `boardLibraryRecords.ts`. */

/** Never rejects: a failed fetch is the `unreachable` record (a box with a retry, healed by the poll). */
async function fetchLibrary(api: ApiClient, lib: string): Promise<LibraryRecord> {
  try {
    const { status, data } = await api.send<DesignAnswer>('GET', `/whiteboards/${encodeURIComponent(lib)}/design`);
    return libraryRecordOf(lib, status, data ?? {});
  } catch {
    return unreachableRecord(lib);
  }
}

/** The libraries of a board, by the comma list `boardLibraryRefs` gives (stable while the refs are). */
export function useBoardLibraries(refs: string): BoardLibraries | null {
  const api = useApi();
  const { vault } = useVault();
  const slugs = useMemo(() => (refs ? refs.split(',') : []), [refs]);
  const results = useQueries({
    queries: slugs.map((lib) => ({
      queryKey: libraryDesignKey(vault, lib),
      queryFn: () => fetchLibrary(api, lib),
      // Only the board's poll says a library changed; a focus or a remount never refetches.
      staleTime: Infinity,
      refetchOnWindowFocus: false,
    })),
  });
  const records = results.map((r) => r.data ?? null);
  const signature = records.map((rec, i) => rec?.sig ?? `${slugs[i]}:loading`).join('|');
  return useMemo(() => {
    if (slugs.length === 0) return null;
    const map = new Map<string, LibraryState>();
    records.forEach((rec, i) => map.set(slugs[i], rec?.state ?? { slug: slugs[i], state: 'loading' }));
    return { map, signature };
    // `records` is fresh each render; the signature names everything the map holds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, slugs]);
}

/**
 * Who uses this board as a library (D8, D14): per master the boards and their copies, and every
 * using board. Asked once per open board and kept fresh by time: a count, never a drawing.
 */
export function useDesignUsers(slug: string | null | undefined) {
  const api = useApi();
  const { vault } = useVault();
  return useQuery({
    queryKey: [DESIGN_USERS_KEY, vault ?? '', slug ?? ''],
    queryFn: () => api.get<DesignUsers>(`/whiteboards/${encodeURIComponent(slug!)}/design-users`),
    enabled: !!slug,
    staleTime: 15_000,
    refetchInterval: () => pollMs(30_000),
  });
}
