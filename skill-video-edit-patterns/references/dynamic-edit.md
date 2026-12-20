# Talking-head dynamic edit

A presenter talks to camera; topic-specific B-roll, graphic beats and synced SFX cut in. The flow and scenes change
every job; the **edit density never drops below the floor** in SKILL.md §6.

## Gates (in order)

1. **Decode the reference (free, if there is one).** Transcribe it, make 0.5 s contact sheets, split stems
   (e.g. demucs) to hear music vs SFX. Write down framing language, tempo, and which technique + sound lands at which moment.
2. **Script + beat plan approval.** Show the script (copyable, no timecodes) and a beat table: family A–F, B-roll scene cards,
   edit technique, SFX. Nothing is generated before approval.
3. **Cost card** for every paid step (see `image-generation-craft`). Approval.
4. **Stills.** Presenter image = identity; environment = reference frame or scene card. Pass the realism gate below.
   Show all stills on one contact sheet plus a 100 % face crop → approval.
5. **Clips.** Talking clips from the approved stills; B-roll silent. Read every clip back with speech-to-text and check the
   last-frame strip for face consistency. Crop face and dark corners at 100 %: look for grain, waxy skin, plastic face.
6. **Edit.** Word-timed captions from the clips → build the timeline from word-anchored events → run the density check →
   stills at event timestamps → fix overlaps → render.
7. **Verify.** Transcribe the final; compare to script; check suspicious words in a cut-out window.

## Word-anchored timing

Write every event against a word, not a timestamp: `at(clip="T4", word="meant", nth=2, end=True)`.
After silence-trimming, word times shift; anchors survive, hand-typed seconds don't.

## Realism gate

Generated talking heads look fake in dark, low-key, teal-graded light: grain, waxy skin, flat faces.

- Take the reference's **mood, not its darkness**: soft key light on the face, natural daylight, open shadows, clean exposure.
  Give colour mood in the edit (a light LUT/filter, ≤ 15 % saturation/hue shift), not in the still.
- Always append to still prompts: `shot on a modern phone, natural daylight, clean exposure, true-to-life skin texture with pores,
  no film grain, no noise, no heavy color grade, no cinematic teal`.
- If the reference is dim, write `same light direction but brighter, soft key light on the face` instead of `same lighting`.
- In doubt, re-generate one still (cheap) before generating seconds of video (expensive).

## Content rules

- With a reference video: **environment and angles from the reference, face and outfit from the presenter.**
- Brand names written plainly in captions and prompts; never phonetic spellings in on-screen text.
- Screens shown in the video are in the video's language; no third-party logos survive in any frame — generate blank
  surfaces and composite the real logo locally with perspective.
- No comment-bait CTAs; end with "Try <Product>" + end card. Disclosure label at the very bottom.
- Real screen recordings beat generated UI. If none exists, rebuild the UI as an animated layer.

## Technical traps

- Generated clips arrive at odd sizes/fps (e.g. 1084×1912 @ 24, 720p) → normalise everything to 1080×1920 @ 30 before editing.
- When B-roll cuts in, speech keeps running underneath from the talking clip → generate that sentence's talking clip long enough.
- Some talking-video models swallow the first word. If it matters, generate with a throwaway lead-in ("okay, …") and trim it.
- B-roll people should not talk: `mouth mostly closed`, `listens, nods`.
- Small leftover text artefacts on a generated screen: paint them out locally instead of paying for another attempt.
- Light denoise (`hqdn3d` at low strength) on generated clips hides residual grain.
- Repairs are partial: regenerate only the broken clip with the same still + same prompt + the one change, and rebuild the timeline.
- Keep a project note of the B-rolls used so the next job for the same product does something new.
