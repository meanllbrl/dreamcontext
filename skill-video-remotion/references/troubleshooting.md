# Troubleshooting

Run `doctor.mjs` first. Most problems show in its first lines.

| Symptom | Cause | Fix |
|---|---|---|
| `No browser found for rendering frames` | Remotion's browser download failed; some versions redirect the download to a docs page | Install Google Chrome, then `export REMOTION_BROWSER_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"` (add to `~/.zshrc`). The template's `remotion.config.ts` and `render.mjs` read it |
| Render says "done" but `out/` is empty | `npx` returned 0 when the child crashed | Use `render.mjs`; it reports ✗ when there's no file |
| Variant JSON ignored, base content always renders | Content nested under `{content: …}`; `--props` shallow-merges | Props must be the JSON itself: `defaultProps={content}` |
| CTA or end card cut off in a long variant | `durationInFrames` hard-coded | Take duration from props in `calculateMetadata` (ready in the template) |
| Output is `yuvj420p` or colours look washed out on some phones | JPEG frames produced full range | `--color-space=bt709` (`render.mjs` sets it) |
| Blank frame or late font | Async load not awaited | Read data in `calculateMetadata`; in components use `useDelayRender()`. Load fonts via `@remotion/google-fonts` |
| Turkish/Polish/Czech letters (ş ğ ı ł ř) in another font or as boxes | Font loaded with only the `latin` subset | `subsets: ['latin', 'latin-ext']` (the kit does this) |
| Russian/Arabic/Japanese text renders as boxes | Design font lacks that script | Take the font from `fontFor(text)` (kit components do) |
| Arabic left-to-right or punctuation on the wrong side | `direction: 'rtl'` missing | If `fontFor(...).rtl`, set `direction: 'rtl'` (the kit does) |
| `captions.mjs`: "Cannot find package @remotion/install-whisper-cpp" | Package not installed in the project | In the project folder `npx remotion add @remotion/install-whisper-cpp`; run the script from the project folder |
| A section switched off in a variant still shows | Key deleted; shallow-merge restored the default | Set the key to `null`: `"hook": null` |
| Studio opens but is unresponsive, hot reload dead | Project in a synced folder (iCloud, OneDrive, Dropbox) | Move it under `~/remotion/`, delete `node_modules`, `npm install` |
| `Version mismatch` or odd type errors | `remotion` / `@remotion/*` at different versions | `npx remotion upgrade`. All at the same version, without `^` |
| Render very slow or the machine freezes | Default concurrency exceeds memory | `render.mjs … --concurrency 2`. Close apps, keep ≥ 10 GB free disk |
| Source video jitters, frames slip or audio drifts | The old video component from `remotion` used (from an old example) | `<Video>` from `@remotion/media` (official skill `embedding-videos.md`) |
| Different result on every render | `Math.random()` or `Date.now()` | `random('fixed-seed')` |
| Disclaimer in the wrong language or twice | Notice painted into the design, or wrong language PNG | Remove the painted one; supply the PNG/text in the content's language |

For an error not listed here, capture the exact error text and the `doctor.mjs` output before asking for
help. Add new fixes to this table.
