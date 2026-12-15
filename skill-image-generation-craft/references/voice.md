# Voice, music and SFX generation

## Choosing a path

| Need | Approach |
|---|---|
| Final VO | the provider's newest multilingual TTS model (e.g. ElevenLabs v3/v4-class, MiniMax speech HD) with an explicitly chosen voice |
| Word/character timestamps for captions | a TTS endpoint that returns timestamps — cheaper and exact compared with transcribing your own TTS |
| Emotional / UGC feel | lower stability (~0.3–0.4) or a model that reads emotion tags |
| Draft timing rehearsal | turbo/flash TTS (roughly half price) — never delivered as final |
| One consistent brand voice | design or pick it once, store the `voice_id` in the project, reuse it |
| Translate an ad | transcribe → translate → same `voice_id` → TTS → re-check the word budget (speech-to-speech does not translate) |
| Same performance, different voice | speech-to-speech |
| Noisy human recording | an audio-isolation model (never on TTS output) |
| Music | a licensed text-to-music model, instrumental, **exactly the ad length** |
| SFX | a licensed library first; generate only what's missing, with an explicit 0.5–3 s duration |

## Parameter traps

- The TTS default model is often an older one, and the default voice an English one: always set `model_id`, `voice_id`, `language_code`.
- `speed` (≈0.7–1.2) is for fine-tuning only; shortening the text comes first.
- Pauses: punctuation and "…" (some models ignore SSML `<break>`), or the model's own pause tag (e.g. `<#0.5#>`).
- Emotion: the model's tag syntax (`[laughs]`, `[whispers]`, `(sighs)`); some emotions only work on specific model versions — test with one line.
- Pronunciation: IPA or pronunciation rules where supported; always rehearse the brand name in a one-line test.
- Numbers, prices, dates spelled out, or enable text normalisation.
- Download returned audio links right away (they expire); don't open audio in the chat.

## Fit the duration — word budget

Approximate ad-tone speaking rate (words per second): English 2.5–2.8 · Turkish 2.0–2.3 · German 2.1–2.4 · Spanish 2.8–3.2 · Arabic 2.0–2.3.
Japanese and Chinese: ~6–7 characters per second.

1. Measure the chosen voice once with a short sentence; log it.
2. Write to ~95 % of the target duration.
3. Too long → cut text (max two rounds); `speed` ±10 %; `atempo` ≤ 1.07 in post.
4. Multi-shot: VO sentence by sentence, each sentence on its own shot.
5. Longer languages slow the visuals; never cut the VO to fit.

## Per-language notes

- German runs 20–30 % longer than English. Arabic: choose the dialect first (MSA / Gulf / Egyptian), then the voice.
- Japanese: compare two providers once with the same line and note the winner.
- Always a native voice per language; for a talking presenter, match the voice to the character's phenotype and age.

## Where money leaks

- Regenerating a whole VO for one word → regenerate that sentence and splice it.
- Music length left blank or long (10 minutes for a 30 s ad).
- A new designed voice for every ad.
- Transcribing or isolating your own TTS output (except for a timing check).
