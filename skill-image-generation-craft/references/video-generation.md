# Video generation — task → options

No default video model: when the user hasn't named one, offer 2–3 options with price and the one-line difference.
Families as of late 2026 (all change fast — verify id, schema, price): MiniMax Hailuo, Wan, Gemini/Veo, Kling, Seedance,
plus talking-avatar and lip-sync models. Public video arenas are a decent quality signal; several families tie at the top,
so price and the specific weakness decide.

## Task → approach

| Task | Approach | Note |
|---|---|---|
| Approved still → video (main path) | image-to-video, 720p/768p, 3–5 s per shot | always set aspect ratio and duration |
| Long single take / multi-keyframe | models with middle keyframes or multi-prompt | you pay per second; splitting into shots is usually cheaper |
| Text-to-video | only for B-roll with no brand, product or character | otherwise still first, then image-to-video |
| Start/end frame | first/last-frame capable models | both frames in the same framing and light |
| Multi-reference consistency | reference-to-video models | name each image's role |
| Talking avatar (photo + VO) | avatar / human-animation models | billed by audio length → trim silences in the VO first; 9:16 |
| New VO on existing footage | lip-sync model | short jobs: the cheapest lip-sync first |
| Extend a clip | extend models (pay only new seconds) | some only extend their own clips |
| Fix a section / restyle | video-edit model | trim the input to the affected seconds first |
| Upscale | video upscaler to 1080p | not 4K for social |
| Localise | face not talking → swap the VO only; talking → VO + lip-sync | never regenerate the video per language |
| 0.5 s hook | the shortest-duration model, or cut one 5 s clip into 6–10 hooks locally | most models have a 3–5 s minimum |

## Defaults that are wrong or expensive — always set

- Aspect ratio often defaults to 16:9 or "adaptive" → set 9:16 (or give a 9:16 input frame when there is no ratio field).
- Duration often defaults to 8 s → the shortest that works.
- Resolution often defaults to 1080p/2K → 720p/768p, upscale the final cut once.
- Native audio often defaults on → off when a separate VO will be added (or strip it in the edit).
- Seeds may be ignored by some versions; don't rely on them for consistency — rely on the same still + same prompt.

## Speech inside generated video

- Native speech only in the model's supported languages; even then transcribe the output. Not word-for-word → mute + separate VO (+ lip-sync).
- Some fast models invent dialogue — don't use them for talking scenes.
- Faces: some models refuse realistic human faces as input (even AI-generated); use their sanctioned asset route or another model.

## Piecewise repair — problem → narrowest fix

| Problem | Fix | You pay |
|---|---|---|
| One shot entirely bad | regenerate that shot: same start still + same prompt + the change | that shot's seconds |
| 1–3 s broken mid-shot | regenerate the shot with the same model, or bridge last good frame → next good frame | bridge: the model's minimum duration |
| Wrong object/colour/background in a section | cut those seconds → video edit → splice back | the cut seconds |
| Ends too early | extend from the last good frame | the new seconds |
| Lips don't match a new VO | lip-sync only | speech duration |
| Audio, music, VO, captions, text, logo, label | editor (ffmpeg / Remotion) | nothing |
| Motion or idea wrong throughout | full regeneration — new card, piecewise price beside it | full duration |

After joining: check seams for colour/light jumps, face/outfit drift, audio cuts. Visible seam → extend the bridge ~0.5 s and cross-fade.

## Ladder

1. Approved stills and a shot list (3–5 s shots).
2. Optional preview only if it is ≥ 3× cheaper than final and the user wants it — it validates idea and motion, not the exact shot; never delivered as final.
3. Each shot at final quality (720p/768p).
4. Join, upscale the **text-free** cut to 1080×1920 once; later fixes upscale only the new seconds.
5. Text, logo, captions, CTA last; disclosure label on top, last.

## Model-specific prompt shapes

- **Image → video (all):** don't describe the scene, only motion and camera. One action per shot.
- **Kling-style:** "Shot 1 … Shot 2 …" with durations (or a multi-prompt field); explicit camera verbs (orbit, track, push in); speaker + tone per dialogue line.
- **Fast/flash models:** short, single-motion prompts; with an end frame, describe the motion between the two frames.
- **Veo-style:** [camera] + [subject] + [action] + [context] + [style]; dialogue in quotes; `SFX:` and `Ambient noise:` lines; `[00:00-00:02]` timing for multi-shot.
- **Seedance-style:** subject → motion → place → look → camera → sound; "cut to" between shots; state each reference image's job. Some versions ignore timestamps and only follow "Shot N".
- **MiniMax-style multi-shot:** `[Shot 1] 00:00` timestamps, ≥ 2 s per shot; disable prompt expansion to keep the prompt verbatim.
- **Hook shots:** first frame mid-action, no establishing shot.
- **Fixes:** write only the difference; start from the logged prompt.
