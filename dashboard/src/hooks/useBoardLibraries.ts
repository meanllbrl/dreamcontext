import { useEffect, useMemo, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useApi, useVault } from '../context/VaultContext';
import { pollMs } from '../lib/windowActivity';
import type { ApiClient } from '../api/client';
import { linkLibraries, unreadLibraries, type RawLibrary } from '../lib/whiteboardDesign';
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

/**
 * The libraries of a board, by the comma list `boardLibraryRefs` gives (stable while the refs are),
 * at ANY depth (atomik zincir: a screen's organisms bring their molecules, those their atoms): each
 * fetched library names the ones it uses, which are fetched in turn; only a cycle stops the walk.
 * The map is flat by slug, each design linked with its own libraries (`linkLibraries`).
 */
export function useBoardLibraries(refs: string, self: string | null = null): BoardLibraries | null {
  const api = useApi();
  const { vault } = useVault();
  const top = useMemo(() => (refs ? refs.split(',') : []), [refs]);
  // Libraries found down the chain, once fetched; kept while the board is open (only the reached ones are drawn).
  const [deeper, setDeeper] = useState<readonly string[]>([]);
  const slugs = useMemo(() => [...new Set([...top, ...deeper])].sort(), [top, deeper]);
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
  const linked = useMemo(() => {
    if (top.length === 0) return null;
    const raw = new Map<string, RawLibrary>();
    records.forEach((rec, i) => { if (rec) raw.set(slugs[i], rec.raw); });
    return { map: linkLibraries(raw, top, self), signature: `${signature}@${self ?? ''}`, unread: unreadLibraries(raw, top, self) };
    // `records` is fresh each render; the signature names everything the map holds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, top, self]);
  const unread = linked?.unread.filter((s) => !slugs.includes(s)) ?? [];
  const want = unread.join(',');
  useEffect(() => {
    if (!want) return;
    setDeeper((prev) => [...new Set([...prev, ...want.split(',')])]);
  }, [want]);
  const pending = !!want || records.some((r) => !r);
  return useMemo(() => (linked ? { map: linked.map, signature: linked.signature, ...(pending ? { pending } : {}) } : null), [linked, pending]);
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
