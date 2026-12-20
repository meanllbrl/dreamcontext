# Listed overlay video

A cinematic background clip loops; on top sit a fixed title, a numbered list (item + optional tag/duration) and a CTA button.
No voice; music added afterwards. Typically 15 s.

## Flow

1. Cost card + approval for the two paid steps (background still, one short silent clip).
2. **Background still** with the portrait template (`image-generation-craft/references/prompt-templates.md` → "Cinematic portrait for text overlay").
   Measure it (below). Show it, get approval. No clip before the still is approved.
3. **One 8 s silent clip** from the still; motion prompt describes only movement, camera locked, `no zoom`.
4. Fill the content JSON → `python3 scripts/text_layers.py content.json` → layers + overlap and safe-zone scan.
5. Disclosure label if the background is generated.
6. Ping-pong the clip to 16 s (`scripts/pingpong.sh`), apply a slow zoom in the edit, overlay layers, rows appearing in sequence.
7. Verify: text bounding box, label present on every frame, exact duration. Report the numbers.

## Don't generate 15 seconds

Generate 8 s and play it forward-then-backward → 16 s seamless. Roughly half the cost, no visible seam.
Do the zoom in the edit (`zoompan`/scale), never in the model: then you can check pixel by pixel that the shoulders never enter the list area.

## Measured layout

- All text inside the safe zone (x 80–1000, y 285–1635); text keeps an inner margin x 140–940.
- **The button glow is ink.** A 22 px blur pushed the glow 30 px past the zone. Keep blur ~14 and lift the button.
- Title and subtitle are fit to the **list width** by binary search, so the block reads as one column.
- Never estimate line spacing from font size: render the upper line on its own layer, read its real alpha bottom, put the next line ≥ 28 px below.
- AND every neighbouring pair of alpha masks before delivery — intersection must be zero.
- Dark background → all text pure white; colour only on the CTA. Dotted leaders sparse (2 px dots every 22 px).

## Measure the background

```python
from PIL import Image; import numpy as np
g = np.array(Image.open("bg_still.png").convert("L").resize((1080,1920))).astype(int)
print("top edge y0-30 bright px:", int((g[0:30,:]>110).sum()))        # must be 0: head not cropped
prof = (g[:,80:1000]>100).sum(axis=1)
print("subject bottom:", max(y for y in range(1920) if prof[y]>150))
for n,y0,y1 in [("title",620,920),("list",930,1480),("cta",1480,1620)]:
    r = g[y0:y1,80:1000]; print(n, "mean=%.1f p99=%.0f" % (r.mean(), np.percentile(r,99)))
```

Text bands should average < 40. Above that, darken the background — don't add a panel.
Measure the **whole clip**, not one still: particles drifting down can lift p99 in the list band. Extract frames at 4 fps and
check the share of pixels > 150 in each band; under ~3 % bold white text still reads.

## Content traps

- "Life-changing" headlines are a claim; use factual ones ("30 BOOKS / one a day, 15 minutes").
- A "DAY 1…30" ladder implies a 30-day programme; if the product has none, use number + category instead (or state the risk once).
- Item names only from the list the user gave; never invent titles. Ask before profanity in titles.
- Adapting someone else's list ad: paraphrase the headline (zero shared 4-grams), change the palette, reorder — no shared item at the same number.
- CTA pill: fill + light outline + soft glow, white text, arrow at the end, the language's own verb ("TAKE THE TEST →"). No "FREE"/"GUARANTEED".
- Logo and captions are asked for, not added by default.
- Write previews inside the job folder (e.g. `out/<job>/preview.png`), not `/tmp`, so the user can open them.
- When you recommend something you didn't measure, say you didn't measure it.
