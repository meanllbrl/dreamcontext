/**
 * The tests that drive the built CLI (`dist/index.js`) fail loudly when that build is older than the
 * source they check (plan hafiza-v2-ayar): a stale dist would run the previous memory code and pass or
 * fail for the wrong reason. Called from a `beforeAll`, so every case of the file fails with the reason.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const REPO = join(import.meta.dirname, '..', '..', '..');

/** The source the memory-version CLI tests exercise: the dispatch entries and every V1 copy. */
const SOURCES = [
  'src/cli/commands/hook.ts',
  'src/cli/commands/init.ts',
  'src/cli/commands/snapshot.ts',
  'src/cli/commands/memory.ts',
  'src/cli/commands/sleep.ts',
  'src/lib/memory-version.ts',
  'src/lib/memory-local-half.ts',
  'src/lib/requires-notice.ts',
  'src/lib/setup-config.ts',
  'src/lib/memory-v1',
  'assets/memory-v1/templates',
];

function newestMtime(abs: string): number {
  if (!existsSync(abs)) return 0;
  const st = statSync(abs);
  if (!st.isDirectory()) return st.mtimeMs;
  let newest = 0;
  for (const entry of readdirSync(abs)) newest = Math.max(newest, newestMtime(join(abs, entry)));
  return newest;
}

/** Throws a clear message when `dist/index.js` is missing or older than the source these tests check. */
export function assertDistFresh(): void {
  const dist = join(REPO, 'dist', 'index.js');
  if (!existsSync(dist)) throw new Error('dist/index.js is missing: run the build (npm run build) before these tests.');
  const built = statSync(dist).mtimeMs;
  for (const rel of SOURCES) {
    const changed = newestMtime(join(REPO, rel));
    if (changed > built) {
      throw new Error(`dist/index.js is older than ${rel}: rebuild (npm run build) before these tests, they run the built CLI.`);
    }
  }
}
