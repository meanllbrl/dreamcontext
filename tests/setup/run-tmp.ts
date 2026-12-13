/**
 * One temp folder per test run, removed when the run ends (field 2026-12-12: ~47,600 test
 * folders in $TMPDIR, the disk 99% full).
 *
 * Every worker, and every process a test spawns, inherits TMPDIR (TEMP / TMP on Windows), so
 * `tmpdir()` inside the run is this folder: a test that forgets its own cleanup, a helper that
 * makes a HOME per file and the temp files of the code under test all go with it. A run killed
 * before teardown leaves ONE `dc-testrun-XXXXXX` folder holding TEST_RUN_MARKER, which `super clean`
 * removes a day later: by that name AND marker, so a test's leftovers are never mistaken for the
 * product's own temp folders. The name stays short on purpose: unix socket paths have room for about 104 characters.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TEST_RUN_MARKER, TEST_RUN_PREFIX } from '../../src/lib/super/disk-leftovers.js';

const KEYS = ['TMPDIR', 'TMP', 'TEMP'] as const;

export default function setup(): () => void {
  const run = mkdtempSync(join(tmpdir(), TEST_RUN_PREFIX));
  writeFileSync(join(run, TEST_RUN_MARKER), `dreamcontext test run, pid ${process.pid}, ${new Date().toISOString()}\n`);
  const saved = KEYS.map((key) => [key, process.env[key]] as const);
  for (const key of KEYS) process.env[key] = run;
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    // A detached child of a test may still be writing: retried, and never a red run.
    try { rmSync(run, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* super clean takes it */ }
  };
}
