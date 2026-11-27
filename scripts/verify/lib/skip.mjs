/**
 * A check that cannot run here is SKIPPED, never red: red means the product disagrees with the check.
 * Two honest reasons exist, and both land here so the line the reader sees is the same everywhere:
 *   - a prerequisite the machine does not have (a real Codex sign-in), or
 *   - the screen the check drove was removed from the product (its successor has its own checks).
 *
 * Throw a SkipRun from anywhere inside main(); the script's `finally` still closes its browser and
 * server, then `runMain(main)` prints one SKIPPED line and exits 0. The line starts with the word
 * SKIPPED so a table built from the logs can tell "skipped" from "passed".
 */
export class SkipRun extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

/** Run a script's main(): a SkipRun is a clean, named skip; any other error is a failure. */
export function runMain(main) {
  main().catch((err) => {
    if (err instanceof SkipRun) {
      console.log(`\nSKIPPED: ${err.reason}`);
      process.exit(0);
    }
    console.error(err);
    process.exit(1);
  });
}
