# iOS Simulator harness (the phone bar)

A phone job is done only when `bar.mjs` passes in the booted iOS Simulator. Desktop Chromium at a
phone width is not evidence: earlier phone fixes passed there and failed on the owner's iPhone.

## Run

    dreamcontext builder heavy -- env DC_VERIFY_DIST=installed node scripts/verify/ios-sim/bar.mjs --label before
    npm run build && dreamcontext builder heavy -- node scripts/verify/ios-sim/bar.mjs --cli dist/index.js --label after

- Default build: the globally installed `dreamcontext` (the cut on this Mac). `--cli` for a branch build.
- Device: `$SIM_UDID`, else the booted Simulator named `$SIM_NAME` (default `iPhone 17`). Other
  sessions may drive other Simulators; pick your own.
- `--flows 1,2,3,5,6,7,8,11` to run a subset (flow 2 opens the long chat the later ones need).
- `--settle <ms>` (default 3000): how long the resumed chat runs on the Mac before the phone looks.
- `--loopback` skips the tunnel (faster, not the owner's path). `--keep` keeps the scratch.
- `--serve`: set up, sign in, then stay up; `ev.sh 'return innerHeight'` runs JS in the page.

Output: `tmp/verify/ios-sim/<label>/bar.json` (rows plus raw per-frame traces), `f<N>.mp4` (one
recording per flow) and `f<N>.png`.

- `--reps <n>` (default 3): how many times flow 1 runs its two re-opens; the bar reports medians.

## Boot split (flow 1, telefon-kucuk-paket C6)

The dashboard sets four marks (`lib/bootMarks.ts`): `dc:dispatch` (dispatcher ran), `dc:boot` (entry
starts), `dc:kept` (kept chats hydrated), `dc:render` (first commit). Per open the bar prints SW start,
ttfb, boot JS loaded (resource timing of `/assets/*.js` started before `dc:boot`), eval (loaded ->
`dc:boot`), the dispatch hop, hydrate, render, shell; then the medians and a projection
(`--ratio`, default 2.0/5.9: eval scaled to a 2.0 MB boot set). WebKit reports no `decodedBodySize`
for SW answers and no long tasks: those columns read 0 / absent there.

`scripts/verify/phone-bundle.mjs` prints the phone boot set from the build's manifest (C3). Today's
monolith (3cea7ab57): JS 5799 KB in 4 files (main 5570 KB), CSS 1327 KB. After the split (W6):
boot JS 1760 KB in 6 files (ceiling 2048 KB), CSS 215 KB (ceiling 400 KB); the whole phone list
(C5) is 154 files, 7581 KB, so its ceiling is 8340 KB (measured + 10%): run with
`--list-max 8540160` bytes (or `DC_PHONE_LIST_MAX=8540160`).

## How it measures

- Scratch HOME, projects `orchard` (300 turns over three days, Threads posts) and `lighthouse`;
  `claude` is `fake-claude.mjs` (streams a long Turkish answer with the "Kökü de belli" paragraph).
- Mac mode starts a quick tunnel as the product does; `bar.mjs` opens a second quick tunnel to a
  proxy (`sim.mjs`) in front of the same phone listener, so the Simulator loads over the real path
  (Simulator -> Cloudflare -> this Mac). The proxy adds an eval bridge to each HTML page (drops the
  page's CSP header for that) and rewrites Host/Origin to the listener's own tunnel host. It also
  logs what reached the Mac, so a re-open shows whether the phone kept its files.
- Touches are real (`idb ui tap/swipe/text`); timings come from the page (rAF traces from the
  touch event the page acts on). The page's top on the screen is calibrated with one real tap.
- What a Simulator cannot show is listed as "owner device", never claimed: haptic ticks, web
  push, the Home Screen widget.

## Gotchas

- A fresh quick-tunnel name is never looked up on this Mac before public resolvers have it
  (macOS caches the NXDOMAIN and the Simulator shares it). If it still fails: `sudo dscacheutil -flushcache`.
- `idb` companions die when another session runs `idb kill`; `sim.mjs` starts the device's
  companion again.
- `rec.sh` records the Simulator around any command; `kbtrack.sh <video>` prints, per frame, where
  the light keyboard starts (keyboard open/close curves from a recording).
