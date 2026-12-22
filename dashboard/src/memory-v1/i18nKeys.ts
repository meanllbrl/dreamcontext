/**
 * Memory V1 copy (plan hafiza-v2-ayar, lane C): the i18n keys whose TEXT V2 changed keep their
 * 8a99127b4 text under `memoryV1.<key>` in I18nContext.tsx. A V1 project reads those; a V2 project
 * reads the plain key. Keys V2 deleted are kept under their own names (nothing to pick).
 *
 * No imports, so root vitest's plain-Node environment loads it directly.
 */

export const MEMORY_V1_KEY_PREFIX = 'memoryV1.';

/** Every key with a V1 text of its own (`memoryV1.<key>` exists in `en`). */
export const MEMORY_V1_OVERRIDDEN_KEYS: readonly string[] = [
  'shell.sw.models.sleep.h',
  'shell.sw.sleep.model',
  'sleep.debt',
  'sleep.tagline.must_sleep',
  'settings.sleep.err_range',
  'settings.sleep.specialists',
  'settings.sleep.specialists_note',
  'settings.sleep.auto_note',
  'settings.sleep.auto_toggle_hint',
  'settings.sleep.auto_more',
  'settings.sleep.auto_trigger',
  'settings.sleep.auto_trigger_hint',
];

const OVERRIDDEN = new Set(MEMORY_V1_OVERRIDDEN_KEYS);

/** The key to look up for a project on memory `version`. */
export function memoryKey(key: string, version: 1 | 2): string {
  return version === 1 && OVERRIDDEN.has(key) ? `${MEMORY_V1_KEY_PREFIX}${key}` : key;
}
