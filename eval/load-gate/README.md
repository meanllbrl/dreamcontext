# Load gate

The app must not go back to downloading what it already holds (task "Uygulama elindekini tekrar
indirmez", plan yeniden-indirme-kok C8). A release passes only with a receipt measured on the load
surface it ships.

## The order

1. The load surface changed: any file `scripts/load-gate-hash.mjs` lists (`LOAD_GLOBS`: the
   transcript index, the change numbers, ETag and the light lists, the client hub and its query
   table, the covered page).
2. Build and measure: `npm run build && npm run verify:refetch-load`. It builds a scratch fixture,
   measures every row with the thresholds on, and on a pass writes `eval/load-gate/RECEIPT.json`.
3. Commit `RECEIPT.json` with the change.

`node scripts/check-load-gate.mjs` (run by `npm run load:gate`, `prepublishOnly` and the
`load-gate` job of `.github/workflows/desktop-release.yml`) passes only when the receipt exists,
says `verdict: "pass"` and its `loadHash` equals the working tree's.

At a release nobody runs step 2 by hand: `npm run install:cut` starts the release checks in the
background, and they measure when the committed receipt is for another load surface and the Mac is
calm. `scripts/release/publish.mjs` commits that receipt with the release.

A row over its limit by at most 5% is measured once more by itself, not the whole run
(`scripts/verify/lib/second-measure.mjs`). The server's rows are a maximum over the whole desktop
part, so they repeat that part. `checks.remeasured` in the receipt counts the rows judged by a
second value.

## The receipt

`{ loadHash, verdict, measuredAt, numbers }`. `numbers` holds named numbers only (requests per
minute, MB per minute, open times, the server's delay); no path, project name or text fits.

## The waiver

The only way past a failing gate is the owner's own words in `DREAMCONTEXT_LOAD_GATE_WAIVER`,
under the memory gate's rules: in CI it is logged as a warning; on a machine it needs a typed
`yes` in an interactive terminal.

## Other modes

- `DC_VERIFY_DIST=<base build>/dist/index.js DC_VERIFY_PHASE=before npm run verify:refetch-load`
  records a base build's numbers (no thresholds, no receipt).
- `REAL=1 npm run verify:refetch-load` reads the installed app (GETs and tab clicks only) and
  prints a table for the owner; it never writes a receipt.
