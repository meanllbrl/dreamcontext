/**
 * How fresh an insight's cached value is (plan uye-insight-izleme C3): the ONE rule the session
 * snapshot's Lab section and a member's WHAT YOU WATCH block share. Cache-only, never a fetch.
 *
 *  - `never`: no successful sync on record (no cache, or a cache with no readable `fetchedAt`);
 *  - `stale`: the last successful sync is at least `ttlMinutes` old;
 *  - `fresh`: younger than that.
 */
export type Freshness = 'fresh' | 'stale' | 'never';

export function insightFreshness(
  cache: { fetchedAt?: string | null } | null | undefined,
  ttlMinutes: number,
  now: number = Date.now(),
): { freshness: Freshness; ageMin: number | null } {
  if (!cache?.fetchedAt) return { freshness: 'never', ageMin: null };
  const ageMin = (now - Date.parse(cache.fetchedAt)) / 60_000;
  if (!Number.isFinite(ageMin)) return { freshness: 'never', ageMin: null };
  return { freshness: ageMin >= ttlMinutes ? 'stale' : 'fresh', ageMin };
}
