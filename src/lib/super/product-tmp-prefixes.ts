/**
 * The temp folder names dreamcontext ITSELF makes in os.tmpdir() (the product, never a test). The
 * legacy test temp match in `disk-leftovers.ts` never claims a folder one of these could have made,
 * whatever its age: such a folder is counted as "unsure" and left alone.
 *
 * Kept whole by tests/unit/super-disk-leftovers.test.ts, which scans `src/` and `desktop/src-tauri/src`
 * for every name made under the temp folder and fails when one is missing here.
 */

/** `mkdtemp(<tmp>/<prefix>)` with a fixed prefix: the folder is exactly `<prefix>` + 6 characters. */
export const PRODUCT_MKDTEMP_PREFIXES: readonly string[] = [
  'dc-access-judge-',
  'dc-agy-models-',
  'dc-agy-probe-',
  'dc-app-',
  'dc-app-dl-',
  'dc-app-run-',
  'dc-assetdrift-',
  'dc-board-',
  'dc-board-shot-',
  'dc-boards-',
  'dc-browser-sites-',
  'dc-claude-models-',
  'dc-codex-',
  'dc-codex-models-',
  'dc-copy-idx-',
  'dc-default-icon-',
  'dc-design-pick-',
  'dc-device-',
  'dc-held-',
  'dc-icon-',
  'dc-join-',
  'dc-media-',
  'dc-mockup-shot-',
  'dc-page-pdf-',
  'dc-page-preview-',
  'dc-page-thumb-',
  'dc-preview-shot-',
  'dc-publish-idx-',
  'dc-quick-',
  'dc-report-check-',
  'dc-room-voice-',
  'dc-voice-',
  'dc-sign-',
  'dc-slack-icon-',
  'dc-studio-',
  'dc-tg-photo-',
  'dc-union-',
  'dc-wb-spec-',
  'dreamcontext-claude-install-',
];

/**
 * Names the product builds from a fixed head plus anything (a slug, a pid, an id): every folder
 * whose name starts with one of these could be the product's.
 */
export const PRODUCT_TMP_FAMILIES: readonly string[] = [
  // The desktop app (Rust): `<head><pid>`, and a pid can be 6 digits, mkdtemp's tail length.
  'dc-app-manifest-',
  'dc-applog-',
  'dc-bi-test-',
  'dc-bundled-node-',
  'dc-cli-choice-',
  'dc-launcher-',
  'dc-move-',
  'dc-node-managers-',
  'dc-node-rt-',
  'dc-updater-',
  'one-app-',
  // The CLI and server.
  'dc-condition-',
  'dc-design-',
  'dc-heavy-',
  'dreamcontext-',
];

/** Could the product have made a folder named `<stem>` + 6 characters? */
export function productCouldOwn(stem: string): boolean {
  return PRODUCT_MKDTEMP_PREFIXES.includes(stem) || PRODUCT_TMP_FAMILIES.some((f) => stem.startsWith(f));
}
