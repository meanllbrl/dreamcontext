/**
 * The bundle an OPEN desktop app runs from, kept on disk when an install replaces it.
 *
 * Once it is deleted macOS can no longer check the running process against its own code, and the
 * microphone permission belongs to that signature. The shell's half, with the measurement, is
 * `desktop/src-tauri/src/running_copy.rs`; it empties this folder at the app's next launch.
 */

import { mkdirSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function runningAppDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'running-app');
}

/** Settle the bundle an install replaced: kept while the app is open, deleted otherwise. */
export function retireBundle(old: string, running: boolean, home?: string): void {
  if (running) {
    try {
      mkdirSync(runningAppDir(home), { recursive: true });
      // Never a `.app`: LaunchServices must not take it for an installed copy.
      renameSync(old, join(runningAppDir(home), `cli-${process.pid}-${Date.now()}.bundle`));
      return;
    } catch { /* another volume, no permission: deleted, as it always was */ }
  }
  rmSync(old, { recursive: true, force: true });
}
