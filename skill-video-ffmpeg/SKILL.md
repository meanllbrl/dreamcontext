---
name: video-ffmpeg
description: Convert, compress, trim, join, normalize audio, burn text/captions and make aspect-ratio variants of short-form videos with ffmpeg, using tested recipe scripts. Read BEFORE writing any ffmpeg command.
version: "1.0"
---

# ffmpeg for short-form video

**In a dreamcontext project the result lives in Studio**: register it, add each fix as a new version, and propose any paid generation there (`dreamcontext studio gen propose`: the owner's click on its cost card spends). Read the design skill's `studio.md` first.

File jobs on a finished or half-finished video: change aspect ratio, compress, trim, join, audio,
text and captions, logo/label overlays, variant batches. Goal: the agent does **not** rediscover ffmpeg;
it runs the tested recipe scripts. Every rule here came from a broken output or hours lost.

Apply the rules, don't lecture the user about them. Ask only about content: which file, which ratio,
which text, which language. Answer in the user's language.

**The user is often a non-technical designer.** So:
- Don't print terminal commands for them to run; run everything yourself. Avoid jargon: say "format"
  not "codec", "quality/size" not "bitrate".
- **Show results visually**: a contact sheet (`frames.mjs --sheet`) or a single frame. Report checks plainly.
- Don't ask for file paths. Open the folder they should drop files into (`open <folder>`) and read names yourself.

`$SKILL` = this skill's folder.

## 0 · Setup and check — before any command

1. `node $SKILL/scripts/doctor.mjs`: which ffmpeg was found and what it can do.
2. **The standard `brew install ffmpeg` has no text, subtitle or whisper support** (`drawtext`, `subtitles`,
   `ass`, `whisper` missing). If you need them: `brew install ffmpeg-full`. It is keg-only, doesn't replace
   the existing ffmpeg, and the scripts find it themselves. Afterwards also run **`brew upgrade ffmpeg`**:
   ffmpeg-full upgrades shared libraries (x265) and the old ffmpeg then fails to start. Details: `references/setup.md`.
   On Linux/Windows use any build that lists `libass`, `whisper` and `libvmaf`; point `FFMPEG_BIN` at it.
3. Inspect the input before working: `node $SKILL/scripts/inspect.mjs <file> [--loudness]`. Resolution,
   ratio, color range, duration, size, loudness and platform fit.

## 1 · Recipe scripts first

The scripts are tested. Don't hand-write the same job as a raw ffmpeg command:

| Job | Script |
|---|---|
| Is the file OK? | `inspect.mjs <file> [--platform tiktok\|meta] [--loudness]` |
| Landscape → vertical, change ratio | `ratio.mjs <video> --ratio 9:16 [--mode blur\|crop\|pad] [--focus 0.5]` |
| Compress to a target size / bring to standard | `compress.mjs <video> [--target-mb 95] [--preview]` |
| Cut | `trim.mjs <video> --start 2 --end 12.5 [--fast]` |
| Join, join with transitions | `concat.mjs a.mp4 b.mp4 … [--transition fade --transition-sec 0.4]` |
| Normalize audio, mix VO + music | `audio.mjs normalize <file>` · `audio.mjs mix --video v --vo vo --music m --duck` |
| Overlay a logo, a label, a green-screen clip | `overlay.mjs <video> --png x.png [--full]` · `--video clip.mp4 --green` |
| Burn text (any language) | `text.mjs <video> --text "…" [--lang xx] [--position top\|middle\|bottom] [--box "#EF3472"] [--start --end]` |
| Captions from speech, burned in (any language) | `captions.mjs extract <video> [--lang xx] [--transcript script.txt]` → `captions.mjs burn <video> --srt words.srt` |
| Contact sheet, cover, GIF, frames | `frames.mjs <video> --sheet \| --cover \| --gif \| --at 0.5,3` |
| Every ratio from one master | `variants.mjs <master.mp4> [--ratios 9:16,4:5,1:1] [--target-mb 95]` |

For anything the scripts don't cover, start from `references/recipes.md`: speed, reverse, loop, freeze,
flash transition, alpha webm, rotation, detection filters.

## 2 · Fixed rules

- **Never write over the original.** Output goes to an `out/` folder next to the input (the scripts do this).
- **Final delivery standard:** H.264 (libx264, `medium`, CRF 18), `yuv420p`, bt709-tagged, tv range,
  AAC 192k 48 kHz, `+faststart`, metadata and chapters stripped. All in `ENCODE` in `_ff.mjs`.
- **The macOS hardware encoder (`videotoolbox`) is for previews only.** ~4× faster but visibly worse,
  and `-q:v` is unreliable. Final output is always libx264.
- **`-nostdin` on every ffmpeg call.** ffmpeg listens to the keyboard; under an agent or in the background
  that hangs it or slows it dramatically (a 45 s video: 12 s alone, 31 min in the background). The scripts
  do it; add it when you hand-write a command. Also avoid piping `-stats` progress output.
- **Pass arguments as an array, not a shell string.** zsh reads `$VAR:l` as "lowercase": `model=$M:language=en`
  broke a path and ate a letter. Hand-written: use `${M}`. zsh also doesn't word-split a variable holding
  several flags; list arguments one by one or use `bash -c`.
- **Audio: normalize first, then mix.** loudnorm in **two passes**: measure, then apply. Single pass misses
  by 2–3 LU. Targets: VO −16, music bed ~−22 LUFS, overall −14…−16 LUFS.
- **Joining: concat filter or xfade, not the concat demuxer.** The demuxer accumulates each part's AAC
  delay and audio drifts ~0.5 s per part.
- **MP3 → MP4: `-map_chapters -1 -dn`.** MP3 ID3 chapters become a data track in MP4 and QuickTime shows
  the video as long as the music.
- **Quality drops on every re-encode.** Don't chain the same file through more than 3 scripts. For
  multi-layer animated work switch to Remotion (below).
- **Text and captions are burned with libass, not drawtext.** drawtext without fribidi prints Arabic
  reversed and broken. libass shapes every script. To burn text by hand, write an `.ass` file and use the
  `subtitles` filter (`_ass.mjs`).
- **Don't copy old examples blindly.** Newer ffmpeg removed options (e.g. drawtext `text_shaping`). If an
  option is "not found", check `ffmpeg -h filter=<name>`.

## 3 · ffmpeg or Remotion?

| ffmpeg (this skill) | Remotion (`video-remotion`) |
|---|---|
| Convert, compress, cut, join an existing video | Design an animated video from scratch |
| Ratio variants, platform limits, batch jobs | Kinetic typography, multi-layer edits, character scenes |
| Audio normalize, VO + music mix | Hand-editing in the Studio by a designer |
| Simple text, captions, logo, label | Complex text animation, content that changes per scene |

They work together: render in Remotion, then make ratio variants and compress with ffmpeg.

## 4 · Multiple languages

Short-form videos ship in many languages. The scripts **detect the script from the text** (`_lang.mjs`);
`--lang xx` wins when given.

| Script | Languages | Font (downloaded on first use) | Note |
|---|---|---|---|
| Latin | en, de, es, fr, it, pt, pl, nl, ro, tr… | Poppins ExtraBold | |
| Extended Latin | vi | Noto Sans Bold | Poppins lacks Vietnamese diacritics |
| Cyrillic, Greek | ru, uk, bg, kk, el | Noto Sans Bold | |
| Arabic, Hebrew | ar, fa, ur, he | Noto Sans Arabic / Hebrew Bold | **right-to-left**, joined letters |
| Japanese, Chinese | ja, zh | Noto Sans CJK JP / SC Bold | **no spaces**: caption unit is a character, page ≤8 chars, break on punctuation |
| Korean | ko | Noto Sans CJK KR Bold | words are spaced |
| Thai | th | Noto Sans Thai Bold | no spaces, page ≤14 chars |
| Devanagari | hi | Noto Sans Devanagari Bold | |

- Whisper mishears brand names and some words in every language. **If a script exists, always pass
  `--transcript`**: text comes verbatim from it, timing from whisper.
- In Japanese and Chinese whisper returns sentences, not words. The script splits each sentence's time
  across its characters.
- Arabic and Thai fonts look small at the same point size; the scripts scale them up.
- In a language variant, regenerate text and VO in that language with a native voice. If the language runs
  longer, slow the picture down; never cut the VO.

## 5 · Short-form rules

- **Sizes:** 9:16 → 1080×1920 · 4:5 → 1080×1350 · 1:1 → 1080×1080 · 16:9 → 1920×1080. FPS 30.
  Talking-avatar videos are often **25 fps**: keep the source fps, forcing 30 breaks lip-sync.
- **Safe zone (9:16):** text, logo and faces inside x 80–1000, y 285–1635. `text.mjs`, `overlay.mjs` and
  `captions.mjs` default inside it.
- **Captions:** at most 3 words per page, dark box, spoken word highlighted, new page at sentence end.
- **Upload limits** (check current platform specs): TikTok ~500 MB, Meta ~1 GB. Aim ~100 MB for fast
  uploads (`--target-mb 95`). Typical duration 5–60 s.
- **Brand assets** (logo, end-card video) come from the user or their asset library. Don't search the web
  for a logo, don't generate one. End card: `concat.mjs ad.mp4 endcard.mp4`; logo: `overlay.mjs --png`.
- **Green screen:** studio green `0x00B140`, similarity 0.12, blend 0.04, then despill (`overlay.mjs --green`,
  `--key-color` for another green).
- **Required labels** (e.g. an "AI-generated" notice): render as a full-frame transparent PNG at the video's
  size and overlay it **last** with `overlay.mjs --png label.png --full`. Never draw it into generated imagery.
  Only on the final deliverable, not on review rounds.

## 6 · Change loop: rerun only the step that changed

- Every step's output stays in `out/`. If the designer dislikes something, rerun **only that step**, not the
  chain. Example: caption color changes → rerun only `captions.mjs burn`; don't redo trim and ratio.
- A wrong word in captions: fix the `.srt` or `.ass` and rerun only the burn step. Don't rerun whisper.
- To check, first grab a frame (`frames.mjs --at`) or a fast preview (`compress.mjs --preview`). Leave the
  final encode for last.

## Don't

- Don't overwrite the original or point `-y` at the input path.
- Don't hand-write long `filter_complex` graphs when a script exists; start from `recipes.md` if you must.
- Don't use unlicensed music or stock; don't upload someone else's private recording to a public service.
- Don't put API keys or personal data into commands, filenames or metadata.

## References

- `references/setup.md`: full-build install, repairing a broken old ffmpeg, fonts, whisper model
- `references/recipes.md`: tested commands for jobs outside the scripts
- `references/lessons.md`: problems hit in production pipelines and while testing these scripts
- `references/troubleshooting.md`: symptom → cause → fix
