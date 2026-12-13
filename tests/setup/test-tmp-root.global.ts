/**
 * ONE temp root per test run, marked as the suite's (task: super clean deletes only test temp).
 *
 * Every temp folder a test makes (and every one the code under test makes while it runs) lands in
 * `<os tmp>/dc-testrun-XXXXXX/`, which holds TEST_RUN_MARKER. `super clean` removes a folder only by
 * that name AND marker, so a test's leftovers can never be mistaken for the product's own temp
 * folders (`dc-media-`, `dc-board-`, `dc-agy-probe-` ... are both). The run root goes at teardown;
 * a run that was killed leaves it for `super clean` (older than a day).
 *
 * Workers get the path through `provide` + tests/setup/test-tmp-root.ts (first setup file).
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { TEST_RUN_MARKER, TEST_RUN_PREFIX } from '../../src/lib/super/disk-leftovers.js';

declare module 'vitest' {
  export interface ProvidedContext { dcTestTmpRoot: string }
}

export function pointTmpAt(dir: string): void {
  // os.tmpdir() reads TMPDIR on POSIX and TEMP/TMP on Windows, on every call.
  process.env.TMPDIR = dir;
  process.env.TMP = dir;
  process.env.TEMP = dir;
}

export default function setup(project: TestProject): () => void {
  const root = mkdtempSync(join(tmpdir(), TEST_RUN_PREFIX));
  writeFileSync(join(root, TEST_RUN_MARKER), `dreamcontext test run, pid ${process.pid}, ${new Date().toISOString()}\n`);
  pointTmpAt(root);
  project.provide('dcTestTmpRoot', root);
  return () => {
    try { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); } catch { /* super clean takes it later */ }
  };
}
