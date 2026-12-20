// The recall corpus fingerprint's source half, stamped into every bundle at build time
// (`process.env.DREAMCONTEXT_CORPUS_SOURCE`, tsup define). The CLI and the recall worker are
// separate bundles and the bundler renames identifiers per bundle (`text` -> `text4`), so the
// source text of a function differs between them: hashing `String(fn)` made the worker and the
// hook see each other's corpus cache as stale. One hash of the files that define the functions
// the fingerprint reads is the same in every bundle of one build, and ANY edit to those files
// (a literal, a regex, a digit) changes it, so a changed doc builder never leaves a stale cache.
// Running from src/ (vitest, tsx) there is one module graph, no stamp, and `String(fn)` is used.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Every file defining a function `corpusBuildFingerprint` or the skills cache key reads. */
export const CORPUS_SOURCE_FILES = [
  'src/lib/recall.ts',
  'src/lib/recall-sections.ts',
  'src/lib/fold-ascii.ts',
  'src/lib/taxonomy.ts',
  'src/lib/session-digest.ts',
  'src/lib/frontmatter.ts',
  'src/lib/features-path.ts',
  'src/lib/excalidraw-text.ts',
];

/** sha1 over the listed files' bytes, each prefixed by its path. */
export function corpusSourceStamp(root = process.cwd()) {
  const h = createHash('sha1');
  for (const rel of CORPUS_SOURCE_FILES) {
    h.update(rel).update('\u0000').update(readFileSync(join(root, rel))).update('\u0000');
  }
  return h.digest('hex');
}
