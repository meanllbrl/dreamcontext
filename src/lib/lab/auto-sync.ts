/**
 * Which insights an AUTOMATIC sync may touch (insight-widget D7, I5): a manual-only insight
 * (`refresh.auto: false`) is never synced on its own, whoever starts the run. One helper for the
 * Lab route's automatic job and the phone widgets' tick, so the two never disagree.
 */
import { getInsight } from './store.js';

export function autoSyncSlugs(contextRoot: string, slugs: readonly string[]): string[] {
  return slugs.filter((s) => getInsight(contextRoot, s)?.refresh.auto !== false);
}
