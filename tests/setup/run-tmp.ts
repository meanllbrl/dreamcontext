/**
 * One temp folder per test run, removed when the run ends (field 2026-12-12: ~47,600 test
 * folders in $TMPDIR, the disk 99% full).
 *
 * Every worker, and every process a test spawns, inherits TMPDIR (TEMP / TMP on Windows), so
 * `tmpdir()` inside the run is this folder: a test that forgets its own cleanup, a helper that
 * makes a HOME per file and the temp files of the code under test all go with it. A run killed
 * before teardown leaves ONE `dc-tr-XXXXXX` folder holding TEST_RUN_MARKER, which `super clean`
 * removes a day later: by that name AND marker, so a test's leftovers are never mistaken for the
 * product's own temp folders. The name stays short on purpose: unix socket paths have room for about 104 characters.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TEST_RUN_MARKER, TEST_RUN_PREFIX } from '../../src/lib/super/disk-leftovers.js';

const KEYS = ['TMPDIR', 'TMP', 'TEMP'] as const;

export default function setup(): () => void {
  const run = mkdtempSync(join(tmpdir(), TEST_RUN_PREFIX));
  writeFileSync(join(run, TEST_RUN_MARKER), `dreamcontext test run, pid ${process.pid}, ${new Date().toISOString()}\n`);
  const saved = KEYS.map((key) => [key, process.env[key]] as const);
  for (const key of KEYS) process.env[key] = run;
  // One empty HOME for the whole run (2026-12-17: 13 files were red on the owner's Mac only, because
  // his own rules in ~/.dreamcontext/me/rules.json, his vault registry and his apps were read as the
  // fixtures' data). Every worker and every process a test spawns inherits it, so a test sees the
  // same home on any machine; a test that fakes HOME still sets its own. A guard that must look at
  // the developer's real home (memory-bench-leak's owner-data scan) reads DREAMCONTEXT_TEST_REAL_HOME.
  const savedHome = process.env.HOME;
  if (savedHome && !process.env.DREAMCONTEXT_TEST_REAL_HOME) process.env.DREAMCONTEXT_TEST_REAL_HOME = savedHome;
  mkdirSync(join(run, 'home'), { recursive: true });
  // Its real path (macOS: /var -> /private/var), so a path a test builds under HOME and resolves
  // (realpathSync) still sits under homedir(): the super worktree check compares the two.
  const home = realpathSync(join(run, 'home'));
  // Playwright looks for its browsers under HOME; the installed ones are in the developer's home.
  if (savedHome && !process.env.PLAYWRIGHT_BROWSERS_PATH) {
    const cache = process.platform === 'darwin' ? join(savedHome, 'Library', 'Caches', 'ms-playwright')
      : process.platform === 'linux' ? join(savedHome, '.cache', 'ms-playwright') : null;
    if (cache) process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
  }
  // Commits a test makes without its own identity still work (CI's runner has none either way).
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = dreamcontext test\n\temail = test@dreamcontext.invalid\n');
  process.env.HOME = home;
  return () => {
    if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    // A detached child of a test may still be writing: retried, and never a red run.
    try { rmSync(run, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* super clean takes it */ }
  };
}
