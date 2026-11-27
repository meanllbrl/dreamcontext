/**
 * A check that cannot run here is SKIPPED, never red: red means the product disagrees with the check.
 * Two honest reasons exist, and both land here so the line the reader sees is the same everywhere:
 *   - a prerequisite the machine does not have (a real Codex sign-in), or
 *   - the screen the check drove was removed from the product (its successor has its own checks).
 *
 * ONE GATE FOR EVERY SKIP: a skip can never hide a red. Every skip states its gates
 * (`{ errors, fails }`): `errors` is what the script's pages collected so far (console and page
 * errors; pass `[]` only when no page was opened before the skip), `fails` the number of checks
 * already red. A skip with any error or failure exits 1 and says why; only a clean one prints
 * `SKIPPED:` and exits 0. A SkipRun without gates cannot even be built.
 *
 * Throw a SkipRun from anywhere inside main(); the script's `finally` still closes its browser and
 * server, then `runMain(main)` prints one SKIPPED line and exits. A script with its own exit path
 * calls `finishSkipped(reason, gates)` instead. The line starts with the word SKIPPED so a table
 * built from the logs can tell "skipped" from "passed".
 */
export class SkipRun extends Error {
  constructor(reason, gates) {
    super(reason);
    if (!gates || !Array.isArray(gates.errors)) {
      throw new TypeError('SkipRun needs its gates: { errors: [...page errors so far], fails?: n } (errors: [] only when no page was opened)');
    }
    this.reason = reason;
    this.gates = { errors: gates.errors, fails: gates.fails ?? 0 };
  }
}

/** Print the skip (or why it is red) and return the exit code: 0 only when no gate tripped. */
export function finishSkipped(reason, gates) {
  const errors = gates?.errors ?? [];
  const fails = gates?.fails ?? 0;
  if (errors.length || fails > 0) {
    console.log(`\nNOT SKIPPED (red): the planned skip was reached with ${fails} failed check(s) and ${errors.length} page/console error(s) before it`);
    for (const e of errors.slice(0, 5)) console.log(`  ! ${String(e).slice(0, 200)}`);
    console.log(`  (skip reason was: ${reason})`);
    return 1;
  }
  console.log(`\nSKIPPED: ${reason}`);
  return 0;
}

/** Run a script's main(): a SkipRun is a clean, named skip; any other error is a failure. */
export function runMain(main) {
  main().catch((err) => {
    if (err instanceof SkipRun) process.exit(finishSkipped(err.reason, err.gates));
    console.error(err);
    process.exit(1);
  });
}
