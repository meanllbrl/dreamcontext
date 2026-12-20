# Lessons

Problems hit in a production ad-render pipeline (around 30 video formats) and while testing these scripts.

## Tooling

- **Standard Homebrew ffmpeg has no text, subtitles or whisper.** `drawtext`/`subtitles`/`ass`/`whisper`
  filters are missing; server render workers built the same way had no libass either. Fix: a full build.
- **Installing ffmpeg-full broke the old ffmpeg:** the shared x265 library was upgraded and the old binary
  would not start. `brew upgrade ffmpeg` fixed it.
- **ffmpeg listens on stdin.** A job under an agent or in the background can hang or crawl. Use `-nostdin`
  and a closed stdin. Piped progress output (`-stats`) made a 38 s job take 400+ s; the scripts use
  `-nostats` when there is no terminal.
- **`-preset slow` is impractical.** A 45 s 1080×1920 video took minutes. At CRF 18 `medium` shows no visible difference.
- **Newer ffmpeg removed drawtext `text_shaping`.** Even docs that mention it give "Option not found"; shaping is now always on.
- **drawtext doesn't measure text.** Long text runs off frame. `text.mjs` estimates size from the longest
  word (glyph ≈ 0.56 em, capitals ≈ 0.66 em). Multi-line text needs centered alignment.
- **zsh `:l` trap:** in `$M:language=en`, zsh read `$M:l` as "lowercase" and the path broke. Write `${M}`.
- **zsh doesn't split variables:** `E="-c:v libx264 -crf 18"; ffmpeg … $E` goes as one argument and ffmpeg
  errors cryptically ("output unconnected"). Use `bash -c '…'` or list arguments individually.
- **whisper `max_len=1` gives a word-level SRT;** `queue=10` stops words being split at the boundary. It
  mishears names and run-together words; when a script exists, take the text from it (`--transcript`).
- **Single-pass loudnorm misses:** −16 requested, −19.3 delivered. Two-pass: −17.4, mix −16.2.
- **Blurred background for ratio change:** boxblur at small size then upscale beats gblur — fast and the
  cleanest 16:9 → 9:16 result.

## Multilingual

- **drawtext breaks Arabic:** reversed order, disconnected letters (no fribidi). libass (ASS + `subtitles`)
  renders AR/JA/KO/RU/TH correctly. The text engine moved to libass.
- **Poppins is Latin-only:** Cyrillic, Arabic, CJK, Thai show empty boxes. One Noto font per script.
- **whisper `max_len=1` is useless in languages without spaces:** Japanese came back as two sentences. The
  duration is split proportionally across characters.
- **A fixed 8-character page cuts a Japanese word in half.** Break on punctuation (、。) or a kana→kanji
  boundary; don't split if ≤3 characters remain before the sentence end.
- **Lowercasing is locale-specific:** applying one locale's rules (e.g. Turkish dotted/dotless i) to every
  language breaks alignment. Use the language's own locale.
- **Arabic and Thai fonts look small** (large line metrics). ×1.35 / ×1.2 for visual parity.

## Production pipeline

- **Screen blend (flash, film burn) must run in RGB:** `format=gbrp`. In YUV it tints magenta.
- **The concat demuxer accumulates AAC delay;** audio drifts ~0.5 s per part. Use concat filter or xfade.
- **MP3 ID3 chapters become a data track in MP4** and QuickTime shows a wrong duration: `-map_chapters -1 -dn`.
- **VP9 alpha:** `-c:v libvpx-vp9` before the input is mandatory; the default decoder drops alpha.
- **Talking-avatar footage is often 25 fps;** forcing 30 breaks lip-sync. Some generators leave a thin white
  edge; crop it.
- **amix `normalize=0`:** the default divides each input by n and the mix comes out quiet. Add `alimiter` at the end.
- **Screen recordings are sped up, not cut** (`setpts=PTS/speed`). Cutting loses the final card's entrance.
- **After trim and concat, `setpts=PTS-STARTPTS` / `asetpts=PTS-STARTPTS`,** or the timeline breaks.
- **More than ~30 overlay inputs** hit the command-line limit; split into batches.
- **A clip with no audio breaks concatenation** or shifts sound. Add a silent track first (`concat.mjs` does).
- **Generated clips come in odd sizes and frame rates** (e.g. 1084×1912 at 24 fps, or 720p). Normalize to
  1080×1920/30 before editing.
