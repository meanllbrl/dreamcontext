// Which sources `dist/` was built from. `build:cli` writes a hash of everything the build reads
// into `dist/build-inputs.json`; the test run compares it with the sources as they are now
// (tests/setup/fresh-dist.ts) and builds first when they differ. Content only, no git and no
// clock: it holds in CI, in a tarball checkout and on uncommitted edits.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Everything `build:cli` compiles or copies (tsup.config.ts). `dashboard/` is left out: no test reads dist/dashboard. */
export const DIST_INPUT_DIRS = ['src', 'agents', 'skill-draw', 'hooks', 'skill', 'skill-initializer', 'skill-agent-core'];
export const DIST_INPUT_FILES = [
  'package.json',
  // The bundled dependencies come from what the lockfile pins.
  'package-lock.json',
  // Imported by src/ from outside it (tests/unit/fresh-dist.test.ts finds any new one).
  'assets/runtime-pins.json',
  'docs/tool-parity.json',
  'tsconfig.json',
  'tsup.config.ts',
  'scripts/build-edge-copy.mjs',
  'scripts/build-first-read-plugin.mjs',
  'scripts/build-stamp.mjs',
  'scripts/corpus-source.mjs',
  'scripts/dist-inputs.mjs',
  'scripts/t3-aliases.mjs',
];

export const DIST_INPUTS_STAMP = 'build-inputs.json';

function filesUnder(root, rel, out) {
  let entries;
  try { entries = readdirSync(join(root, rel), { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '.DS_Store') continue;
    const path = `${rel}/${e.name}`;
    // Generated example boards are not copied into dist/ (tsup.config.ts).
    if (/^skill-draw\/(?:.*\/)?examples\/[^/]*\.excalidraw\.md$/.test(path)) continue;
    if (e.isDirectory()) filesUnder(root, path, out);
    else if (e.isFile()) out.push(path);
  }
}

/** sha1 over every input's path and bytes. A missing input is simply not part of it. */
export function distInputsHash(root = process.cwd()) {
  const files = DIST_INPUT_FILES.filter((f) => existsSync(join(root, f)));
  for (const d of DIST_INPUT_DIRS) filesUnder(root, d, files);
  const h = createHash('sha1');
  for (const rel of files.sort()) {
    h.update(rel).update('\u0000').update(readFileSync(join(root, rel))).update('\u0000');
  }
  return h.digest('hex');
}

export function writeDistInputsStamp(distDir, hash) {
  writeFileSync(join(distDir, DIST_INPUTS_STAMP), `${JSON.stringify({ hash })}\n`);
}

/** Why `dist/` is not a build of these sources, or null when it is. */
export function distStaleReason(root = process.cwd()) {
  if (!existsSync(join(root, 'dist', 'index.js'))) return 'there is no dist/index.js';
  let stamped;
  try { stamped = JSON.parse(readFileSync(join(root, 'dist', DIST_INPUTS_STAMP), 'utf-8')).hash; } catch {
    return 'dist/ does not say which sources built it';
  }
  return stamped === distInputsHash(root) ? null : 'the sources changed since dist/ was built';
}
