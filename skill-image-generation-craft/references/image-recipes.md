# Image recipes — task → approach

Model names are examples of families as of late 2026 (GPT Image, Nano Banana, Seedream, Recraft, Ideogram, Flux…).
Verify the current id, schema and price before use; the user's named model always wins.

| Task | Default approach | Alternative | Only with a reason |
|---|---|---|---|
| New still — final | a strong general model at high quality, target aspect ratio | a second family for a different look | max quality tiers, 2K/4K |
| New still — exploration | the same model at low quality, or a very cheap fast model | — | — |
| Text inside the image (incl. non-Latin) | a text-strong model at high quality and high reasoning | another text-strong family | dense multi-block copy: top quality tier |
| Fix an existing image | edit model, optional mask (white = change, black = keep) | another family's edit | — |
| "Change this here" with markings | edit with a transparent markup PNG (arrows/circles only, same size as the image) | — | not combined with a mask |
| Transparent element (icon, product, sticker) | `background: transparent` + png | generate, then background-removal model | — |
| Short loop / GIF | models that support gif output with frame count/duration | a video model | — |
| Localise text into another language | change the source design/HTML layer (free) | edit model on the flat file | layer-splitting text models |
| Character / mascot consistency | fixed reference set + edit model | another edit family | a fine-tune only for a long-lived mascot |
| Change aspect ratio | re-layout in the design tool when text is live | an outpaint/reframe model | — |
| Upscale | only the winner, a dedicated upscaler | a "crisp" upscaler | print-grade upscalers only for print |
| Background removal / object masks | a segmentation model | — | — |
| Vector / SVG | a vectorise model | — | — |
| Product photo | edit model with the product as reference | a product-shot model | try-on models for apparel |
| Brightness, contrast, crop, colour | locally (design tool, ffmpeg) | — | never send to a model |
| App screen mockup | generate a phone with a blank screen, composite the real screenshot | — | never let the model draw UI text |
| 20 hook variants | 1 image + 20 text layers (design tool / Remotion) | a cheap model × 20 | 20 separate high-quality renders |

## Parameters to set explicitly

- Size: 9:16 → 1088×1920 (multiple-of-16 models) or 1080×1920 · 4:5 → 1024×1280 / 1080×1350 · 1:1 → square.
- Count 1. When variants are requested, each variant changes one thing.
- Quality: final = high; exploration = low. Read the price of top tiers first — quality and size drive cost.
- Reasoning/thinking effort: low for simple scenes (faster), high for dense text and layout.
- Output: png for layers and transparency; jpeg/webp with compression for smaller files.
- Seeds where supported; log them for reproducibility. Some models multiply cost with `max_images` > 1.
- Megapixel-billed models: 720×1280 ≈ 0.9 MP.
- Leave ~15 % empty at the top and ~25 % at the bottom for platform UI on social placements.

## Prompting by family

- **Instruction-following image models (GPT Image style):** text in quotes with font, weight, colour, placement; spell unusual words letter by letter;
  state the use ("9:16 social ad"); name references ("Image 1: product, Image 2: style"). In edits: "change only X, everything else identical",
  and repeat what to keep on every round.
- **Sentence-driven models (Nano Banana style):** full sentences, not tag lists: [references] + [their relationships] + [scene].
- Lock line at the end of every prompt (`prompt-locks.md`). One concept per call.
- Right-to-left scripts: have every output checked letter by letter, or add the text as a layer.

## Layered composition

Build the final frame from layers, not one generation:
1. Background/scene (generated, text-free).
2. Subject or product cut-out (generated with transparency, or segmented).
3. Real UI screenshots composited into blank device screens; real logos composited with perspective.
4. Typography (design tool, HTML, Remotion, or `video-edit-patterns/scripts/text_layers.py`) — measured, overlap-checked.
5. Disclosure label last, top layer, bottom of frame.

## Measure, don't eyeball

- Top edge (y 0–30) bright-pixel count = 0 → the subject's head isn't cropped.
- Subject bottom boundary vs where text will go.
- Mean brightness of each text band < ~40 for white text; if higher, darken the background rather than adding a panel.
- Contact sheet of all stills (face crops at 100 %) before any video is generated from them.
