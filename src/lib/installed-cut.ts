import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SHA_RE = /^[0-9a-f]{40,64}$/;

/** A package dir's stamp sha; a symlinked stamp or one whose real path leaves the package is none (K6, as super/returns.ts readBuildStamp). */
function stampSha(pkgDir: string): string | null {
  try {
    const root = realpathSync(pkgDir);
    const p = join(pkgDir, 'dist', 'build-commit.json');
    if (lstatSync(p).isSymbolicLink() || lstatSync(join(pkgDir, 'dist')).isSymbolicLink()) return null;
    const real = realpathSync(p);
    if (!real.startsWith(root + sep)) return null;
    const j = JSON.parse(readFileSync(real, 'utf-8')) as { sha?: unknown };
    return typeof j.sha === 'string' && SHA_RE.test(j.sha) ? j.sha : null;
  } catch { return null; }
}

/**
 * The installed cut: the commit the dreamcontext running now was built from (its
 * `dist/build-commit.json`). Every job ships into it (install:cut refuses a branch that does not
 * contain it), so it is the right place for a new worktree to start and the right base to read a
 * job's own diff from.
 *
 * Measured 2026-12-20 (the widget hold fix, 4 files): its worktree started from the code
 * checkout's HEAD, a 19 Nov fix branch 2,735 commits behind the installed cut. The job had to move
 * onto the cut by hand, and `builder lane` read its diff against `main` (16 Nov): thousands of
 * files, `full: permissions path`, so the simple-job rules (its tests only, no full suite, no
 * heavy line for its proof) never applied.
 *
 * Null when the stamp is missing or its commit is not in `repoCwd`'s repo (another product).
 */
export function installedCutSha(repoCwd: string, pkgDir: string = ownPackageDir()): string | null {
  if (process.env.DREAMCONTEXT_INSTALLED_CUT === '0') return null;
  const sha = stampSha(pkgDir);
  if (!sha) return null;
  const r = spawnSync('git', ['--no-lazy-fetch', 'cat-file', '-e', `${sha}^{commit}`], { cwd: repoCwd, stdio: 'ignore' });
  return r.status === 0 ? sha : null;
}

/** The package this module runs from: `<pkg>/dist/<bundle>.js` in an install, `<repo>/src/lib/` from source. */
export function ownPackageDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return /[\\/]dist$/.test(here) ? dirname(here) : join(here, '..', '..');
}
