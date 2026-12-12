/**
 * One temp folder per test run, removed when the run ends (field 2026-12-12: ~47,600 test
 * folders in $TMPDIR, the disk 99% full).
 *
 * Every worker, and every process a test spawns, inherits TMPDIR (TEMP / TMP on Windows), so
 * `tmpdir()` inside the run is this folder: a test that forgets its own cleanup, a helper that
 * makes a HOME per file and the temp files of the code under test all go with it. A run killed
 * before teardown leaves ONE `dc-run-XXXXXX` folder, which `super clean` removes a day later.
 * The name is short on purpose: unix socket paths have room for about 104 characters.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const KEYS = ['TMPDIR', 'TMP', 'TEMP'] as const;

export default function setup(): () => void {
  const run = mkdtempSync(join(tmpdir(), 'dc-run-'));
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
