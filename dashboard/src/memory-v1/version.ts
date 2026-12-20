import { useMemo } from 'react';
import { useI18n } from '../context/I18nContext';
import { useMemoryVersion } from '../hooks/useMemoryVersion';
import { memoryKey } from './i18nKeys';

/**
 * Which memory this project runs, as the sleep pages pick their face (plan hafiza-v2-ayar, lane C).
 * Until `GET /api/memory/version` answers (loading, an error, an older server) the project counts
 * as V1: today's behaviour is the safe default, and the mark is the only way to V2.
 */
export function useMemoryVersionNumber(): 1 | 2 {
  return useMemoryVersion().data?.version === 2 ? 2 : 1;
}

/** `useI18n` for a V1 component: a key whose text V2 changed reads its V1 text. */
export function useI18nV1(): ReturnType<typeof useI18n> {
  const ctx = useI18n();
  return useMemo(() => ({ ...ctx, t: (key: string) => ctx.t(memoryKey(key, 1)) }), [ctx]);
}
