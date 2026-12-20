# Kit and `content.json`

The template's `src/kit/` folder and `src/Ad.tsx`. Built against Remotion 4.0.x. After upgrading Remotion,
render one still frame and check it.

## `content.json` schema (the `Ad` composition)

Times are in **seconds**; the code converts to frames. `null` switches a section off.

```jsonc
{
  "width": 1080, "height": 1920, "fps": 30,            // talking-avatar source: often 25
  "background": {
    "video": "broll.mp4",        // or "image": "bg.jpg", or only "color": "#10101c"
    "trimBeforeSec": 0, "playbackRate": 1, "muted": true, "color": "#000"
  },
  "hook":   {"text": "…", "highlight": "30 days", "box": false, "font": "Poppins", "fromSec": 0, "toSec": 3},
  "tweet":  null,                // {"name","handle","text","avatar","likes","zoom","theme","fromSec","toSec"}
  "vo":     {"src": "vo.mp3", "fromSec": 3, "volume": 1},
  "captions": {"src": "vo-captions.json", "fromSec": 3, "maxWords": 3, "style": "box", "yRatio": 0.62},
  "music":  {"src": "music-norm.mp3", "volume": 0.6, "duckTo": 0.39, "trimBeforeSec": 0},   // normalized source
  "endCard": {"startSec": 21.5, "durationSec": 3, "video": null, "logo": "brand/logo.png", "title": "…", "cta": "Try it now", "accent": "#FFD400"},
  "disclaimer": {"image": "disclaimer.png"},       // or {"text": "Made with AI"} or null
  "showSafeZone": true
}
```

- **Total duration** = `endCard.startSec + endCard.durationSec`.
- `endCard.startSec` = end of the VO + ~0.3 s. Compute it from the VO length measured with `ffprobe`,
  never guess:
  `ffprobe -v error -show_entries format=duration -of csv=p=0 public/vo.mp3`
- Caption times are relative to the VO: if `captions.fromSec` is omitted, `vo.fromSec` is used. Don't set
  the two differently or sync breaks. If you want no captions during the hook, start the VO after the hook.
- Music ducking windows are derived from caption timings automatically. Never hand-write windows.
- `endCard.video` and `logo` are the user's own brand files under `public/`. If a closing video exists,
  `durationSec` is its length.

## Components

| Component | Key props | Notes |
|---|---|---|
| `HookText` | `text`, `highlight` (word(s) to colour), `box`, `font`, `y`, `maxFontSize` | Fits the longest word to 90 % of the safe zone with `fitText`. Use `box: true` over video. Font and direction picked from the text |
| `fontFor(text, preferred)` | text, preferred Latin font | `{fontFamily, script, rtl, nospace}`. In any new component ALWAYS take the font from here, never `FONTS.Poppins` directly (non-Latin text renders as empty boxes) |
| `Captions` | `captions` (Caption[]), `maxWords`, `style` (`box` / `outline`), `yRatio`, `activeColor` | Splits pages at ≤ maxWords and sentence ends |
| `TweetCard` | `name`, `handle`, `text`, `avatar`, `likes`, `zoom`, `theme` | Generic look, no real logo or badge |
| `EndCard` | `video` **or** `logo`, `title`, `cta`, `background`, `accent` | If `video` is set, only it plays |
| `MusicBed` | `src`, `volume`, `duckTo`, `voWindows`, `fadeOutSec`, `trimBeforeSec` | Use `trimBeforeSec` to land the track's drop on the hook |
| `Disclaimer` | `image` or `text` | PNG = full-frame transparent overlay; text = small line at the bottom. Always the top layer |
| `SafeZoneGuide` / `useSafeBox()` | none | In new components always take positions from `useSafeBox()`, never hard-code pixels |

## Three example formats

**1 · Text hook + VO + captions + end card** (most common)

```json
{"hook": {"text": "I wish I knew this 30 days ago…", "highlight": "30 days", "box": true, "fromSec": 0, "toSec": 3},
 "background": {"video": "broll.mp4"}, "vo": {"src": "vo.mp3", "fromSec": 3},
 "captions": {"src": "vo-captions.json"},
 "music": {"src": "bed.mp3"}, "endCard": {"startSec": 22, "durationSec": 6, "video": "brand/closing.mp4"}}
```

**2 · Social-post hook** (post card instead of a text hook)

```json
{"hook": null, "tweet": {"name": "…", "handle": "…", "text": "…", "zoom": true, "fromSec": 0, "toSec": 3.5},
 "background": {"color": "#e9edf2"}}
```

**3 · Silent text video** (no VO, only hook and end card)

```json
{"vo": null, "captions": null, "music": {"src": "bed.mp3", "volume": 0.35},
 "endCard": {"startSec": 4, "durationSec": 3, "title": "…", "cta": "…"}}
```

Each example is a **variant file** layered over `content/content.json`. Because `--props` shallow-merges,
top-level keys you don't write come from the defaults.

## Producing caption JSON

`Captions` expects the `@remotion/captions` format (`text`, `startMs`, `endMs`, `timestampMs`,
`confidence`; the space before a word is inside `text`).

- From a VO, use `scripts/captions.mjs` (whisper.cpp, local): merges sub-word pieces and aligns the text to
  the script. Run from the project folder:
  `node $SKILL/scripts/captions.mjs /tmp/vo16k.wav public/captions.json script.txt --lang en`.
  `--lang ja|zh|th` (or a script in that alphabet) → the unit is the character.
- If you already have an SRT, see the official skill's `import-srt-captions.md`.
- Check the transcript against brand and product names; whisper often misspells them. Fix in the JSON.

## Disclaimer

Never paint a notice into the artwork. Either drop a transparent full-frame PNG at the video's size into
`public/` and set `"disclaimer": {"image": "disclaimer.png"}`, or use a short text line
(`"disclaimer": {"text": "…"}`) in the content's language. One per video, top layer, final delivery only.
