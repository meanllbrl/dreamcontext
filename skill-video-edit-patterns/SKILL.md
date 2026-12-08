---
name: video-edit-patterns
description: Editing craft for short vertical (9:16) ads and social videos — beat planning, scene families, edit vocabulary with synced sound effects, kinetic typography, word-synced captions, listed-overlay layouts, audio levels and a measurable edit-density floor. Read before planning or editing any short-form video, whatever tool renders it (Remotion, HyperFrames, ffmpeg, an NLE).
version: "1.0"
---

# Video edit patterns — short-form vertical video

**In a dreamcontext project the result lives in Studio**: register it, add each fix as a new version, and propose any paid generation there (`dreamcontext studio gen propose`: the owner's click on its cost card spends). Read the design skill's `studio.md` first.

Tool-agnostic editing craft. Rendering lives in `video-remotion` (animated, layered builds) and `video-ffmpeg`
(file work, captions burn-in, variants). Asset generation discipline lives in `image-generation-craft`.

Apply the rules; don't lecture the user about them. Ask only about content: message, language, assets, references.

## 1 · Pick the format first

| Format | What it is | When |
|---|---|---|
| **Talking-head dynamic edit** | One presenter talks to camera; B-roll, graphic beats, cards, splits and synced SFX cut in | Story, testimonial, "how I did X" — `references/dynamic-edit.md` |
| **Kinetic typography (faceless)** | Every spoken word is on screen: headline + word-synced caption + punch words + infographics | Explaining a mechanism, data, a list — `references/kinetic-typography.md` |
| **Captioned talking head** | One narrator, 2–3 silent B-rolls, a recreated app/UI scene, word-by-word captions with 3D/pop beats | Simple native-feeling UGC — sections 4–5 below |
| **Listed overlay** | A looping cinematic background clip + fixed title + numbered list + CTA button, music only | "30 things…", reading lists, routines — `references/listed-overlay.md` |

Formats share one skeleton: **hook → body → CTA/end card**, and one measurement discipline (section 6).

## 2 · Write the script as the storyboard

- Split the script into **beats**, one sentence each: hook · problem · proof/emotion · solution · mechanism · result · CTA.
  The order flexes with the angle (story, list, comparison, confession, "you didn't know this").
- **Hook ≤ 3 s, readable on frame 0.** Four proven flavours: *relatable pain* (2nd person), *open loop* (1st person,
  "watch"), *contrarian story* ("they told me to… so I did"), *big number* (a statistic you can picture).
  Start in the middle of the action — no establishing shot.
- Sentences ≤ 12 words. New sentence = new shot, so short sentences = faster cuts.
- Put the payload word at the **end** of the sentence: it lands on the cut.
- Repeat the key noun instead of pronouns — on screen, "it" means nothing out of context.
- Only claims the product really makes, only numbers you were given. No guarantees, no invented features.
- Get the script **and** the beat-by-beat plan approved before anything is generated or rendered.

## 3 · Plan every beat (scene families)

Give each beat exactly one visual decision:

| Family | Shows | Use for |
|---|---|---|
| A · Talking set | 2–3 fixed angles of the presenter (wide / close / second wide) | emotion, claim, CTA |
| B · Product in use | hands + screen, the real product recording (split or full) | solution, mechanism |
| C · Persona's life | the user's real environment and daily task | problem, context |
| D · Result moment | the payoff made visible (relief, celebration, freedom) | result, closing |
| E · Social proof | comments, messages, a conversation, a crowd | objection, proof |
| F · Graphic beat | card over blurred background, giant word, label, logo — needs no footage | numbers, key words |

Rules: at least **5 B-rolls** from B–E and at least **3 different families**; never two B-rolls of the same family back to back.
Scenes come from **this** product and **this** topic — never recycle the previous job's B-roll list.
Write a scene card per B-roll before prompting: `R# · beat · family · setting (1 sentence) · one action · camera · what's on screen`.

## 4 · Captions

- **Chunks of 1–3 words**, never single words and never full sentences; break at sentence end, comma or a ≥0.3 s pause; balance chunks.
- Dark box or strong shadow; the spoken word highlighted; a new page at each sentence end.
- **Captions never drop out** in captioned formats: every word belongs to a chunk, gaps between chunks ≤ 0.4 s. When a
  graphic needs the space, move the caption's `y` — don't delete words.
- Suppress captions only where the screen already shows the same words (hook stack, giant word, label, kinetic scene).
- Line width ≤ ~860 px at 1080 wide; the real fix for overflow is a shorter chunk, not a smaller font.
- Never on the face. Typical `y`: ~930–960 on a wide shot, lower (~1360–1770) when a graphic sits in the middle.
- Upper-case by the language's own rules (Turkish `İ`, German `ß`). Space-less scripts (ja/zh/th) chunk by characters (~8 per page).
- Speech-to-text mishears brand names and rare words in every language: always align against the known script.

## 5 · Edit vocabulary — every visual event gets a sound

| Technique | Look | Sound (synced) |
|---|---|---|
| Hook stack | words slam in line by line top-left, one giant accent word | bass impact at the **end** of the key word |
| Card shrink | main video scales to a rounded card (~0.82, radius ~52) over a dark grid + blurred B-roll copy | whoosh on entry |
| Giant word | word slams 1.6→1 with a strong ease-out, accent colour | impact on word end |
| Comment / message pop | white cards pop one by one, overshoot ease, slight rotation | pop per card |
| Label | dark pill with a coloured label; captions pause | click |
| B-roll cut | full-screen silent B-roll while speech continues underneath | short whoosh; typing on keyboard shots |
| Split screen | presenter top half, product recording bottom half | whoosh, then notification ~0.35 s later |
| Logo hit | logo appears when the name is spoken (light/dark lockup by background) | impact at end of the name |
| Light leak / flash | warm radial gradient, screen blend, ~0.12 s in / 0.3 s out | cinematic whoosh |
| Closing stack | closing sentence stacked over B-roll, last line giant | riser ~2 s before, impact on last word |
| Punch-in zoom | same shot, ~0.2 s scale-in | — |
| Colour-block page | full accent-colour page with one slammed word | impact |
| Rise from a mask line | headline rises out of a mask line | soft whoosh |
| Count-up | number counts on the spoken word | tick / click |
| Cursor tap on UI | cursor moves, presses (scale ~0.82), ripple | tap / click |

- **Hit on the word's end, not its start** — a bass hit on the start masks the word.
- Long noise-based effects (glitch, typing > 1.5 s) never sit under speech; peak alignment makes them start early and hiss.
- Recreate product UI rather than pasting screenshots when you need motion: real colours, icons and components only,
  nothing the product doesn't have. On-screen phone/monitor content in the video's language.
- Remove dead pauses between words automatically (silence detection), keep the breath at sentence ends.

## 6 · Measured quality floor

Run `scripts/edit_density_check.py <timeline.json>` before rendering. Any ✗ → add events, then measure again.

- ≥ 5 visual events per 10 s · longest event-free stretch ≤ 3.5 s
- ≥ 4 sound effects per 10 s · ≥ 8 distinct techniques · ≥ 5 B-rolls (talking-head formats)
- Hook text + a hit inside the first 1.5 s; at least one card or cut inside the first 5 s.

Kinetic formats: scenes 1.5–4 s, never < 0.8 s, avoid > 6 s; 7–14 scenes in ~30 s.

## 7 · Audio

- Normalise each source first (two-pass loudnorm): **VO −16 LUFS**, music bed ~−18…−22 LUFS before mixing.
- Music under VO ≈ 12–14 dB below the voice (gain ~0.2–0.26 on a normalised bed), ducked while speech runs, fading out over the last 1–1.5 s.
- SFX relative gains that work: pop 0.75 · whoosh 0.5 · impact 0.4–0.45 · typing 0.45 · notification 0.45 · riser 0.3 · chime 0.5.
- **Final master: two-pass loudnorm −14 LUFS, true peak −1 dBTP.**
- Instrumental music only under dialogue — vocals mask speech. Licensed music only; commercial hits are off-limits in paid ads.
- No music given? Measure the reference first (`scripts/audio_profile.py`), then search royalty-free libraries for that texture. See `references/music-and-sfx.md`.

## 8 · Layout (1080×1920)

- **Safe zone: x 80–1000, y 285–1635** for text, logos and faces. Platform UI covers the top ~15 % and bottom ~25 %.
- Text keeps its own inner margin (~x 140–940); a glow or shadow is ink and must stay inside the zone too.
- Measure, don't estimate: render each text block to its own layer, read the real alpha bounding box, place the next block ≥ 28 px below it,
  and AND neighbouring alpha masks — intersection must be zero (`scripts/text_layers.py` does this and exits on failure).
- On dark backgrounds keep all text pure white; colour only on the CTA. Hierarchy comes from weight and size.
- If text doesn't read, darken the background itself rather than adding a panel; measure band brightness across the **whole clip**, not one frame.
- Disclosure labels (e.g. "made with AI") are overlaid last, at the very bottom, as a prepared transparent PNG — never drawn by a model.

## 9 · Review loop

1. Contact sheet of the source/reference (`ffmpeg -i ref.mp4 -vf "fps=2,scale=216:-1,tile=8x4" -frames:v 1 sheet.jpg`) to read framing, tempo and which technique lands where.
2. After building: stills at the beat timestamps, not a full render. Check the critic list:
   text clipped or overlapping · caption covering a graphic · empty frame · weak contrast · a number on screen the VO doesn't say ·
   last frame isn't the end card · frame 0 mid-animation.
3. Score a 12-frame sheet out of 10, fix the worst 3 issues, rebuild.
4. Fix only the broken layer: wrong caption word → edit the subtitle file and re-burn; one bad shot → regenerate that shot only.
5. Final: transcribe the render and compare word by word with the script; check loudness and the end card.

## Files

Python scripts need `numpy` (and `Pillow` for `text_layers.py`): `python3 -m pip install numpy pillow`. Shell scripts need `ffmpeg`.

- `references/dynamic-edit.md` — talking-head pipeline, realism gate, B-roll rules, technical traps
- `references/kinetic-typography.md` — VO copy rules, 15 scene types, storyboard rules, motion recipes, layout numbers
- `references/listed-overlay.md` — looping background, measured text layout, ping-pong loop, traps
- `references/music-and-sfx.md` — measuring a reference track, choosing and placing music, SFX library tips
- `scripts/edit_density_check.py` — quality-floor check on a timeline JSON
- `scripts/text_layers.py` — title + list + CTA layers with overlap and safe-zone scan
- `scripts/audio_profile.py` — tempo, loudness and band energy of a reference audio
- `scripts/pingpong.sh` — turn an N-second clip into a seamless 2N-second loop
