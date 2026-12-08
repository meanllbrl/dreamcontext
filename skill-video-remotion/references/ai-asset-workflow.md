# Building a video from AI assets

End-to-end flow for a ~45 s, 7-scene video whose visuals, voice and music are generated, then assembled
in Remotion. Paid steps need a plan card and explicit approval first (SKILL.md §6).

## Order

1. **Pick the concept from evidence.** If performance data for past videos exists, know which themes and
   formats won before writing. Don't start from the concept you like best.
2. **Script → VO.** Speech runs ~2 words/s (English and most Latin languages). For 45 s write ~75–85 words
   and leave 4–5 s for the end card. Generate the final VO with a high-quality TTS model and download the
   file. If the TTS returns word timestamps, use them; otherwise time the VO with `scripts/captions.mjs`
   (local whisper, free) and fit scenes to those word times. Fast/turbo TTS models are for timing drafts only.
3. **Check pronunciation of names.** Run the VO through speech-to-text. If a brand or product name is heard
   as another word, ask the user; a phonetic spelling in the TTS input may be needed.
4. **Character consistency:** first generate ONE character reference image. Generate every scene with an
   image-edit model, passing that reference (usually an `image_urls`-style field in the model schema), and
   say "use this exact character" in the prompt. Repeat the locking traits (hair, accessory, outfit) in
   every prompt.
5. **Image → video:** the user picks the video model; present 2–3 options with price and difference. Each
   scene is a separate clip, so only a disliked scene's clip is regenerated. Image-to-video outputs often
   arrive at **24 fps** and slightly off-size (e.g. ~1076×1924); place them with `objectFit="cover"`. Fit a
   clip to its scene length with `playbackRate` (0.75–1.0 looks natural). Some clips take 10+ minutes;
   do other work while waiting, never re-submit.
6. **Music:** generate **at least 15 s longer** than the video, not more. Generated tracks start their own
   outro early: a track requested at 45 s began fading at 38 s and the end card went silent. Don't use the
   tail; `MusicBed`'s fade does the closing.
7. **Normalize audio before mixing — mandatory:**
   ```
   ffmpeg -nostdin -i vo.mp3    -af loudnorm=I=-16:TP=-1.5:LRA=11 -ar 48000 -map_metadata -1 -map_chapters -1 -b:a 192k vo-norm.mp3
   ffmpeg -nostdin -i music.mp3 -af loudnorm=I=-18:TP=-2:LRA=11   -ar 48000 -map_metadata -1 -map_chapters -1 -b:a 192k music-norm.mp3
   ```
   TTS output came in at −29 LUFS; un-normalized, the video ended at −26 LUFS, far too quiet. With
   normalized sources, `MusicBed volume` ~0.6 → total ~−16 LUFS. (Single-pass loudnorm can miss the target
   by 2–3 LU; for exact results measure first and apply in a second pass.)
8. **Captions:** `scripts/captions.mjs` (whisper.cpp, local). Whisper splits words into pieces and mishears
   names. The script merges pieces and **aligns the text to the script** letter by letter. Whisper times
   tend to run ~0.25 s early; shift captions by +0.25 s if they feel ahead.
9. **Check:** key frames → full render → `check-output.mjs` → loudness:
   `ffmpeg -nostdin -i out/x.mp4 -af ebur128 -f null - 2>&1 | grep -A1 Integrated` (target −14 to −16 LUFS).
   Measure the end-card range separately (`-ss 41 -t 3`); if it's silent the music ended early.

## `generation.json`: so a single scene can be regenerated

Write at the project root after every generation step:

```json
{
  "characterRef": {"model": "<image-model>", "prompt": "…", "url": "https://…", "file": "public/character-ref.png"},
  "vo": {"model": "<tts-model>", "voice": "…", "text": "…", "file": "public/vo.mp3"},
  "music": {"model": "<music-model>", "prompt": "…", "durationMs": 60000, "file": "public/music.mp3"},
  "scenes": [
    {"id": "s3", "name": "Morning kitchen", "vo": "10.2–21.9 s",
     "image": {"model": "<image-edit-model>", "prompt": "…", "ref": "characterRef", "url": "…", "file": "public/scene/s3.png"},
     "clip": {"model": "<image-to-video-model>", "duration": "10", "prompt": "…", "file": "public/clip/k3.mp4"},
     "cost": 0.0, "version": 1}
  ]
}
```

When a scene is regenerated, `version` increments, the new file is `k3-v2.mp4`, and the old record is kept
under `previous`.

## Hand-editable scene writing

For a one-off video (not a JSON variant) that the user will edit by hand in Studio:
- Each clip is its own `<Video name="…">` with plain numbers: `from`, `durationInFrames`, `trimBefore`,
  `playbackRate`.
- Texts are `<Interactive.Div name="…">`, inline style, animation via `interpolate()` inside the style.
- If `<Composition defaultProps={{…}}>` is written inline, Studio's Props save button works.
