# Music and sound effects

## 1. Measure before you suggest

If there is a reference video, decode its audio for free and suggest the texture you measured, not what is trending:

```bash
python3 scripts/audio_profile.py reference.mp4
```

It prints duration, RMS, an estimated tempo and the energy share of four bands. A mid band of 40 %+ means strings/guitar/orchestral
body — not bass-heavy club music. For stems, run a source separator (e.g. demucs) and look at the drum onsets.

## 2. Choosing a track

- Shelves named `dark`, `suspense`, `trailer`, `horror` return horror music. Self-improvement content wants determination, not threat:
  search `inspiring powerful`, `motivational`, `build-up`, `cinematic motivation`. Energy/youth: `phonk`, `energetic sport`.
  Warm: `emotional inspiring`, `uplifting`.
- Prefer short tracks (40–60 s): the structure is already at ad scale.
- Check: a hit in the first half-second (a silent intro kills the hook), a lift around the moment the CTA appears, a full mid band.
- Instrumental only under dialogue.

## 3. Sources and licensing

- The user's own licensed file first.
- Royalty-free libraries that allow commercial use without attribution (e.g. Pixabay Music, YouTube Audio Library, Uppbeat — read each licence).
  Many library download links need a browser session: hand the user a short list of track links with duration and one-line description; they download.
- A licensed text-to-music model as a fallback, sized to the exact ad length (never a default 10-minute track).
- Commercial hits and platform "organic-only" music libraries are **not** usable in paid ads (takedown and account risk). Never rip audio from video sites.

## 4. Placing music

```bash
ffmpeg -nostdin -y -i video.mp4 -ss <start> -t 15 -i music.mp3 \
  -filter_complex "[1:a]loudnorm=I=-14:TP=-1.5,afade=t=out:st=14.5:d=0.5[a]" \
  -map 0:v -map "[a]" -c:v copy -c:a aac -b:a 192k -shortest out.mp4
```

- Pick the 15 s slice so the lift lands where the button appears.
- Music alone: it is the only layer, no ducking. With VO: bed ~0.15–0.26 gain, ducked under speech, fade the last 0.5–1.5 s.
- If an end-card video has its own audio, either it plays or the music does — never both.

## 5. Sound effects

- Keep a small, licensed SFX kit: impact/bass hit ×2, whoosh (short, regular, cinematic), pop, click, typing, notification, ping, riser, chime, key-press.
- Align the effect's **peak** to the event, not its file start. Place hits on word ends.
- Long noise beds (glitch, typing > 1.5 s) never under speech; use a single key-press for cuts instead.
- Generate a custom effect only when the kit lacks it; give an explicit 0.5–3 s duration.
- Meme/trend sounds: use the original licensed recording from a library rather than a generated imitation.
