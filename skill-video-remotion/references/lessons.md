# Lessons from production render pipelines

General problems you will meet in any Remotion or video project. Each one cost a broken output once.

## Remotion

- **The browser download can break.** In some versions Remotion's Chrome Headless Shell download URL
  redirected to a docs page instead of a binary; `browser ensure` and rendering failed with
  "No browser found". Fix: point to a local Chrome with `REMOTION_BROWSER_EXECUTABLE`. The template reads it.
- **`npx` can swallow a crash.** When the child process died, `npx` exited 0 and the error showed as
  "exit null". Call the CLI directly with `node node_modules/@remotion/cli/remotion-cli.js` and measure
  success by the output file existing. `render.mjs` does this.
- **`--props` shallow-merges.** Nested content isn't overridden. A deleted key brings the default back;
  write `null` to switch a section off.
- **A fixed `durationInFrames` cuts the ending.** A long-VO run dropped the CTA and end card. Compute
  duration from props in `calculateMetadata`.
- **Measure real asset durations.** Never estimate; read with ffprobe and convert (`Math.round(sec * fps)`).
- **JPEG frames produce full range.** Even with `--pixel-format=yuv420p` the output came out `yuvj420p`.
  `--color-space=bt709` fixes it.
- **Long renders** (10–15 min) can hit the `delayRender` timeout. Prepare heavy assets in
  `calculateMetadata`, or raise `--timeout`.

## Video and audio

- **Talking-avatar videos are often 25 fps.** Forcing them to 30 breaks lip-sync. The composition follows
  the source.
- **Avatar exports may have a thin white edge.** Cropping a few pixels from the border is a cheap defence.
- **Audio levels:**
  - VO around −14 to −16 LUFS, music bed −18 to −21 LUFS.
  - Under VO the music drops by about 35 % (ducking) and comes back within 0.5 s after the VO ends.
  - Keep true peak between −1.5 and −3 dBTP. The first "music too quiet" complaint came from ducking too hard.
- **Looping music has audible seams.** Don't loop melodic beds (piano etc.); pick a long enough track.
- **AAC delay accumulates when joining parts.** The ffmpeg concat demuxer summed each part's AAC priming
  and audio drifted ~0.5 s per part. Join parts in Remotion with `<Series>` / `<TransitionSeries>`; with
  ffmpeg use the concat **filter**.
- **MP3 cover art and chapters leak.** ID3 CHAPTER data became a data track in MP4 and QuickTime showed the
  video at the music's length. In ffmpeg `-map_chapters -1 -dn`; in Remotion, if needed, clean the audio
  first with `ffmpeg -i in.mp3 -map_metadata -1 -map_chapters -1 out.mp3`.
- **Screen blends (flash, film burn) happen in RGB.** Blending in YUV tints magenta. CSS
  `mixBlendMode: 'screen'` in Remotion is RGB, so it's fine.
- **Screen recordings are sped up, not cut.** Cutting kills the last card's pop-in. Fit with `playbackRate`.

## Text

- **Design fonts cover Latin only** (Poppins, Inter, Montserrat…). Russian/Arabic/Japanese text falls back
  or renders empty boxes. The kit loads a Noto font per script via `fontFor`.
- **Languages without spaces:** word paging doesn't work in Japanese/Chinese/Thai. Joining whisper pieces
  on spaces turns a whole sentence into one "word". The unit is the character.
- **Lower-casing is locale-specific:** applying `toLocaleLowerCase('tr')` to another language (İ/ı) breaks
  alignment.
- **Extended Latin:** if a font is loaded with only the `latin` subset, letters like Turkish ş ğ ı,
  Polish ł ż, Czech ř go missing or fall back. `latin-ext` is required (the kit loads it).
- **Captions ≤ 3 words** on a dark box: the shared rule of every format that performed well.
- **An uncovered script doesn't error, it renders boxes.** In your own component take the font from
  `fontFor(text)` and check one frame whenever the language changes.
- **Brand spelling:** transcription misspells brand names. Check final captions against a name list.
