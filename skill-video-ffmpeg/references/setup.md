# One-time setup

## 1. A full ffmpeg build

macOS:

```
brew install ffmpeg-full
brew upgrade ffmpeg
node <skill>/scripts/doctor.mjs
```

- **Why "full":** the standard `brew install ffmpeg` lacks text (`drawtext`), subtitles (`subtitles`/`ass`),
  whisper and libvmaf. `ffmpeg-full` brings libass, freetype, harfbuzz, whisper.cpp, libvmaf, rubberband, zimg.
- **Keg-only:** `ffmpeg-full` doesn't go on PATH and doesn't replace the existing `ffmpeg`. The scripts find
  it at `/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg` (or `/usr/local/opt/...` on Intel). To force another build
  set `FFMPEG_BIN=/path/to/ffmpeg`.
- **`brew upgrade ffmpeg` is required:** installing ffmpeg-full upgrades shared libraries (x265 etc.). The old
  ffmpeg then fails with `Library not loaded: libx265.<n>.dylib`. Upgrading the standard ffmpeg relinks it.
- The download is ~1–2 GB with dozens of dependencies and can take 10–20 minutes. Start it in the background.

Linux / Windows: any static "full" build that lists `libass`, `libvmaf` and (ffmpeg ≥ 8) `whisper` in
`ffmpeg -filters` works. Set `FFMPEG_BIN`.

## 2. Fonts (automatic)

Text and caption scripts download the right font for the detected script (Poppins ExtraBold for Latin, Noto
for everything else) on first use into `~/.cache/video-ffmpeg/fonts/`. System fonts are not used: not every
font covers every diacritic, and the look would differ from machine to machine.

## 3. Whisper model (automatic)

`captions.mjs extract` downloads `ggml-small.bin` (~460 MB) once into `~/.cache/video-ffmpeg/whisper/`.
On Apple Silicon (Metal) a 40 s voice-over transcribes in about 4 s.

## 4. Smoke test

```
node <skill>/scripts/doctor.mjs          # every row ✓
node <skill>/scripts/inspect.mjs <any video>
```
