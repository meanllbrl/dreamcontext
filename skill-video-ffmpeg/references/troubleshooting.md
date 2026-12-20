# Troubleshooting

Run `doctor.mjs` first, then `inspect.mjs <file>`.

| Symptom | Cause | Fix |
|---|---|---|
| `No such filter: 'drawtext'` / `'subtitles'` / `'whisper'` | Standard Homebrew ffmpeg | `brew install ffmpeg-full && brew upgrade ffmpeg` |
| `Library not loaded: …libx265….dylib` | Another package upgraded a shared library | `brew upgrade ffmpeg` (or `brew reinstall ffmpeg`) |
| Job runs for minutes, CPU low | ffmpeg waiting on stdin or progress output being piped | `-nostdin`, close stdin, send output to a file (scripts do this) |
| `Option not found` (e.g. `text_shaping`) | Option removed in a newer version | `ffmpeg -h filter=<name>` for current options |
| Text runs off frame | drawtext doesn't measure text | `text.mjs` (auto-fits) or a smaller `--size` |
| Multi-line text left-aligned | No alignment given | ASS alignment 8/5/2 (scripts do it) |
| Letters are empty boxes (Russian, Arabic, Japanese…) | Font lacks that script (Poppins is Latin-only) | `text.mjs`/`captions.mjs` detect the script and fetch the right Noto font; else pass `--lang xx` |
| Arabic reversed or letters disconnected | drawtext was used | Burn with libass (`text.mjs`, `captions.mjs`) |
| Japanese captions in one block or split mid-word | Language without spaces | `captions.mjs` uses character units + punctuation breaks; `--chars 10` for bigger pages |
| Audio drifts further with each joined clip | concat demuxer | `concat.mjs` (concat filter) |
| QuickTime shows a far too long duration | MP3 chapters became a data track | `compress.mjs` (strips metadata and chapters) |
| Magenta tint on a flash transition | Screen blend done in YUV | Blend in `format=gbrp`, then `format=yuv420p` |
| Alpha webm has a black background | Default VP9 decoder | `-c:v libvpx-vp9` before the input |
| Washed-out colors on phones, or won't play | `yuvj420p` / `yuv444p` | `compress.mjs` → `yuv420p`, tv range |
| File exceeds the platform limit | Bitrate too high | `compress.mjs --target-mb 95` (reports VMAF) |
| Green halo around a keyed subject | Spill not removed | `overlay.mjs --green` (includes despill) |
| A name is wrong in the captions | Whisper misheard | `captions.mjs extract --transcript script.txt`, or fix the `.srt` and rerun only `burn` |
| Mix is far too quiet | amix normalization or unnormalized sources | `audio.mjs mix` (two-pass normalize + `normalize=0`) |
