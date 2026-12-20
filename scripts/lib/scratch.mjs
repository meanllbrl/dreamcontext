/**
 * THE scratch place for every measurement, benchmark, eval and verify script (owner, 2026-12-20:
 * a script that leaves its heavy copies behind is broken). Scratch (fake brains, fake HOMEs,
 * browser profiles, clones) lives under ONE known root, `$TMPDIR/dreamcontext-runs/`, and is
 * removed when the process exits. Only the result file stays, written wherever the script keeps
 * its results (never inside the scratch folder).
 *
 * A run that crashed or was killed leaves its folder: the automatic clean (src/lib/super/
 * auto-clean.ts) removes anything under the root older than a day that no process uses.
 *
 * DC_KEEP_SCRATCH=1 keeps the folders (debugging a harness).
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const RUN_SCRATCH_DIR = 'dreamcontext-runs';

/** The known root (created on demand). */
export function runScratchRoot() {
  const root = join(tmpdir(), RUN_SCRATCH_DIR);
  mkdirSync(root, { recursive: true });
  return root;
}

const tracked = new Set();
let hooked = false;

/** Remove `dir` when this process exits (sync: the `exit` event allows nothing else). */
export function removeOnExit(dir) {
  if (process.env.DC_KEEP_SCRATCH === '1') return dir;
  tracked.add(dir);
  if (!hooked) {
    hooked = true;
    process.on('exit', () => {
      for (const d of tracked) { try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ } }
    });
  }
  return dir;
}

/** A fixed-name scratch folder under the root (two runs of the same name share it). */
export function namedScratch(name) {
  const dir = join(runScratchRoot(), name);
  // A reused folder is marked in use now: the automatic clean goes by its age.
  if (existsSync(dir)) { const t = new Date(); try { utimesSync(dir, t, t); } catch { /* best effort */ } }
  return removeOnExit(dir);
}

/** A fresh, unique scratch folder under the root (mkdtemp). */
export function freshScratch(prefix) {
  return removeOnExit(mkdtempSync(join(runScratchRoot(), `${String(prefix).replace(/[^A-Za-z0-9._-]+/g, '-')}-`)));
}
