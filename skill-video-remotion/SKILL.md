---
name: video-remotion
description: Build, edit and render short-form videos (ads, reels, explainers) locally with Remotion — one-command project from a tested template, data-driven content JSON, kinetic hook text, word-timed captions in any language, music ducking, end card, key-frame checks and a fixed output standard. Read BEFORE opening a Remotion project, writing Remotion code or rendering.
version: "1.0"
---

# Local Remotion video workspace

**In a dreamcontext project the result lives in Studio**: register it, add each fix as a new version, and propose any paid generation there (`dreamcontext studio gen propose`: the owner's click on its cost card spends). Read the design skill's `studio.md` first.

For producing short-form video with Remotion on the user's own machine. The point: the agent does
**not rediscover Remotion from scratch**. Setup is one command, the template is verified, and the kit
components are tested. Every rule below was paid for with at least one broken output.

Apply the rules, don't lecture the user about them. Ask only about content: text, language, assets.
Answer in the user's language.

**The user is often a non-technical designer.** Act accordingly:
- Don't hand them terminal commands; run everything yourself. Avoid jargon: say "video" not
  "composition", "settings" not "props".
- **Show results visually**: put key-frame PNGs side by side, then open Remotion Studio.
- Ask the user to drop assets into a folder. Open it yourself (`open ~/remotion/<name>/public`), read the
  file names yourself, never ask for paths.

`$SKILL` = this skill's folder (usually `~/.claude/skills/video-remotion`).

## 0 · Setup and checks — no code before these pass

1. **Is the machine ready?** `node -v`, `ffprobe -version`. If either is missing follow `references/setup.md`.
2. **Projects always start from the template:** `node $SKILL/scripts/new-project.mjs <lower-case-dashed-name>`.
   - The project lands in `~/remotion/<name>` (outside any synced folder).
   - All Remotion packages are installed at the same, exact version.
   - The official Remotion agent skills are installed into the project's `.claude/skills/`.
   - Start the agent **from that folder**.
3. **Brief:** at most 4 questions: subject, language, hook text, voice-over yes/no. Have assets dropped in
   `public/`. Then write `content/<variant>.json` yourself.
4. **Doctor:** `node $SKILL/scripts/doctor.mjs <project>` → no render until you see `✓ Ready to render.`
   On ✗ see `references/troubleshooting.md`.
5. **License:** Remotion requires a paid Company License for organisations above a small team size
   (<https://www.remotion.dev/docs/license>). If work is commercial and the license status is unknown,
   flag it to the user once. Personal experiments are free.

## 1 · Never write the API from memory

The Remotion API changes between versions. Examples: video and audio now come from `@remotion/media`,
`trimBefore` replaced `startFrom`, `Easing.spring` exists. Code copied from an old example silently
misbehaves.

- Before writing markup, load the official **`/remotion-best-practices`** skill inside the project and
  read the sub-file for the topic: animation, audio, captions, transitions, fonts, measuring.
- **The official skill owns the API; this skill owns the video craft.** On conflict: API questions → the
  official skill; output and format rules → this skill.
- Need a new `@remotion/*` package? Use `npx remotion add <package>` — it pins the matching version.
  Never plain `npm i`.

## 2 · Kit first, new code second

The template ships with a tested kit (`src/kit/`, details in `references/kit.md`). Don't rewrite what's there:

| Component | Purpose |
|---|---|
| `HookText` | Text of the first 1–3 s. Auto-fits the safe-zone width, highlighted word(s), pop-in |
| `Captions` | Short-form burned captions. Max 3 words per page, new page at sentence end, spoken word highlighted |
| `TweetCard` | Social-post hook card. Generic look, optional slow zoom |
| `EndCard` | A ready closing video, or a generated logo + title + CTA |
| `MusicBed` | Music bed. Ducks automatically under voice-over, fades at the end |
| `Disclaimer` | Optional legal/AI notice overlay (PNG or text), always the top layer |
| `SafeZoneGuide` | Safe-zone frame. Visible only in Studio, never rendered |

`src/Ad.tsx` assembles them from `content/*.json`: hook → body (background, VO, captions) → end card.
`src/schema.ts` is the Zod schema of the same structure; Studio's form is generated from it. If you add a
field to the JSON, add it to the schema too, otherwise it won't appear in the form.
New formats are built on top of the kit. Write a new component only when the kit can't do it.

## 3 · Work data-driven

- **Content in JSON, code in components.** A variant = a new `content/<variant>.json`, zero code change.
- **Props = the JSON itself.** `--props` **shallow-merges at the top level**:
  - Don't nest content under `{content: …}`, or overrides stop working.
  - To switch a section off in a variant, don't delete the key — **write `null`** (`"hook": null`). A
    deleted key falls back to the default content.
- **Duration is computed from content** (`calculateMetadata`), never a hand-written `durationInFrames`. A
  fixed duration cuts off the end card of a longer variant.
- External data (caption JSON, asset sizes) is read inside `calculateMetadata`. Reading it inside a
  component needs `delayRender`.
- Assets live in `public/` and are referenced with `staticFile()`. No absolute paths.

## 4 · Short-form video rules

These are defaults; if the user deliberately wants something else, do that.

- **Structure:** hook (first 1–3 s, one idea, big text) → body → end card. **The end card enters AFTER
  the voice-over and captions end**; it never talks over speech.
- **Brand assets come from the user:** logo, closing video, product footage go in `public/`. Never
  generate a logo with an image model, never pull a real brand's logo from the web. If no closing video
  exists, use the kit's logo + title + CTA end card. Watch a supplied closing video before using it — it
  may carry an outdated name or the wrong language.
- **Text:** stays inside the safe zone (9:16: x 80–1000, y 285–1635). Captions max 3 words, on a dark box.
- **Audio:** **normalize first** (VO −16, music −18 LUFS; commands in `references/ai-asset-workflow.md`).
  TTS output often arrives at about −29 LUFS. VO dominates: with normalized sources, music ~0.6 and about
  65 % of that under VO. Music runs through the end card and fades in the last 1–1.5 s. If the closing
  video has its own audio, play either it or the music, never both.
- **FPS:** 30. Talking-avatar sources are often **25 fps** — match the source's fps so lip-sync survives;
  never force the source.
- **Multiple languages:**
  - The kit detects the script **from the text** (`fontFor`): Latin uses the design font (Poppins etc.),
    Cyrillic/Greek/Vietnamese use Noto Sans, Arabic/Hebrew use Noto Sans Arabic/Hebrew (**right-to-left**),
    Japanese/Chinese/Korean/Thai the matching Noto font. Fonts load on first use. Design fonts cover Latin only.
  - **Languages without spaces** (ja/zh/th): the caption unit is the character, ~8 characters per page,
    breaking on punctuation. `scripts/captions.mjs … --lang ja` produces character-timed JSON.
  - Whisper mishears brand names and some words in every language. If a script exists, always pass it.
  - Text and VO are regenerated in the target language with a native voice. In a shorter language the end
    card enters earlier; in a longer one slow the visuals, never cut the VO.
- **Disclaimer:** if the video contains AI-generated assets and your platform or client requires a notice,
  set `disclaimer` (PNG or text). Never paint it into the artwork itself.

## 5 · Studio is the designer's screen

Every job ends by opening Studio, not by rendering: `node $SKILL/scripts/studio.mjs ~/remotion/<name> --comp <video-id>`.
The script checks the project, starts Studio in the background, opens the browser on that video and prints
the URL. If Studio is already running it returns the same URL. `--stop` closes it.

- `content/content.json` → **Ad**; `content/<v>.json` → **Variants / Ad-<v>**. A new JSON file appears
  in Studio the moment it is saved.
- Tell the user these three things, short and in this order:
  1. Pick the video on the left, press space to play.
  2. **⌘J → Props**: text, timing and colours change from the form; the preview updates live.
  3. **Render** button → the file lands in the project's `out/` folder. The output standard lives in
     `remotion.config.ts`, so no settings need changing.
- **Changes in the Props panel are not persistent.** The save button doesn't work in this template because
  content comes from JSON. To keep a setting the user either tells you, or copies the Props panel's
  **JSON** view; you write it into `content/<v>.json`.
- **Free-form scenes** (something the kit doesn't cover) should be draggable on the canvas: write elements
  as `Interactive.Div`, styles inline as plain values (no constants, spreads or computed values), animation
  via `interpolate()` inside the style. Details in the official `remotion-interactivity` skill. Kit
  components compute their position, so they are edited from the form, not dragged.

## 6 · Change loop: fix at the cheapest layer

Rendering and generating are expensive: every full render costs minutes and tokens, every regeneration
costs model credits. So the user edits **in Studio, without rendering**. When something is disliked,
**only that field** changes. Climb the ladder from the bottom; don't go up while a lower layer suffices:

| Layer | What | Cost | Example |
|---|---|---|---|
| 1 · By hand in Studio | The user does it | 0 tokens, 0 credits | Change/move/scale text. Trim, shift, speed a clip. Adjust music level or caption offset |
| 2 · Small code/JSON change | You do it, Studio refreshes instantly | Few tokens, 0 credits | New highlight text, colour, scene order |
| 3 · Regenerate **one scene** | Only the disliked scene's image or clip | One scene's credits | "Scene 3: the character isn't smiling" → only s3/k3 |
| 4 · Regenerate the VO | Only if the words change | TTS + captions + scene timing | Last resort |

Rules:
- **Never full-render to check.** Preview is in Studio. If a frame check is needed, grab 1–3 frames of the
  changed scene only (`--frames`). The full render happens **once**, after the user says "done".
- **Never regenerate an existing asset.** Every project keeps a `generation.json`: each scene's prompt,
  reference image, model, file and cost. To regenerate one scene, take its prompt from there, add only the
  requested change, pass the same reference image — the character stays consistent.
- **New file next to the old one** (`k3-v2.mp4`). Only that `src` changes in the code. Rolling back is free.
- **Plan card and approval before spending credits:** before every paid generation (even one scene) show a
  plan card (scene, model, count, unit price, total, and a cheaper option that does the same job if one
  exists) and get the user's explicit approval. The user picks the video model.
- If the VO changes, recompute captions with `scripts/captions.mjs`. Shift scene timings to the new VO in
  Studio or code; don't regenerate the visuals.

## 7 · Render and check

```
cd ~/remotion/<name>
npx remotion studio                                                   # preview
node $SKILL/scripts/render.mjs --still 45 --props content/<v>.json    # single frame → look at it
node $SKILL/scripts/render.mjs --props content/<v>.json --out out/<v>.mp4
node $SKILL/scripts/check-output.mjs out/<v>.mp4 --ratio 9:16
```

- **Look at key frames before the full render:** hook, first caption, end card. Grab them in one go:
  `npx remotion render Ad out/frame --frames=45,120,260 --image-format=png`. Don't re-run a 30-second
  render for a typo.
- The output standard (H.264, `yuv420p`, **bt709**, CRF 18, AAC 192k) lives in `remotion.config.ts`, so the
  CLI, `render.mjs` and Studio's Render button all produce the same file. `render.mjs` also calls the CLI
  with `node` instead of `npx` and measures success by the output file actually existing.
- If `check-output.mjs` reports ✗, the output is not shared.

## Don't

- Put API keys, passwords or `.env` into the project, JSON or `public/`. Keys live in environment variables
  and are referred to by name.
- Use unlicensed music or stock. Don't upload someone else's private recording to a public service.
- Copy a real brand's logo or verification badge. Social-post and app UIs stay generic.

## References

- `references/setup.md`: one-time machine setup
- `references/kit.md`: kit components, the `content.json` schema, three example formats, caption prep
- `references/lessons.md`: solved, general Remotion and video problems
- `references/troubleshooting.md`: symptom → cause → fix table
- `references/ai-asset-workflow.md`: end-to-end video built from AI assets (image, video, TTS, music) and hand-editable scene writing
- `scripts/captions.mjs`: word-timed captions from a VO, aligned to the script, any language (whisper.cpp, local). Run from the project folder
- File jobs (ratio variants, compression, burning captions with ffmpeg): sibling skill `video-ffmpeg`
