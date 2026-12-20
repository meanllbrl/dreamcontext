# Prompt locks — land it on the first try

Most correction rounds come from the first prompt not saying what must **not change** and what must **not appear**.
Parameters come from the model schema, not from here.

## 1. The lock line — at the end of every prompt

- **Exact counts:** "exactly two arms", "exactly eleven cards", "a single person".
- **Framing:** face angle ("three-quarter, not full profile"), shot size, "no other person or hand in frame".
- **Text-bearing surfaces** (signs, screens, calendars, packaging): "no letters or digits" — or the exact approved text.
- **Selfie / UGC:** "no phone frame, no record button, no camera interface, no username".
- **Talking or smiling faces:** "natural, straight adult teeth; eyes open".
- **Positive vs forbidden:** build the scene positively ("an empty street"); state the bans on numbers, text and UI explicitly.
  Models with a negative-prompt field get exclusions there; models without one get them in the lock line.

## 2. Image → video

- **No transformation verbs:** "becomes", "transforms", "morphs", "turns into". The end state belongs to a still; motion to the clip.
  A visible change needs two clips and a cut, or a first/last-frame model.
- **Continuity lock:** "the phone stays in the same hand", "the background colour does not change", "no cuts, no transitions".
- **Camera:** without a reason, "the camera holds still, no movement". Prefer slow/fast, small/large over "slight".
- **Visible gestures, not emotion names:** not "happy" but "the corners of the mouth lift, shoulders relax".
- **Early action for short shots:** the beat inside the first 1–2 s — you pay for the generated duration.

## 3. Multi-shot work and characters

- **Describe every shot on its own:** light, colour, outfit, place in every shot line. "The same kitchen" brings a different kitchen.
- **Fixed character description:** age, hair, face, outfit in one sentence, repeated word for word in every shot; store it in `generation.json`.
- **Limit each reference's role:** "image 1 for the face only", "image 2 for the product only".
- **Character sheet in one call:** no text, flat light, front / side / back. If panels drift, regenerate the sheet.
- **Clean the reference frame first** (phone, hands, captions), then "keep the composition exactly".
- **Look before joining:** put the middle frames of all shots side by side; call out jumps.
- **Storyboard trick:** generate a 2×2 or 3×3 grid image and use each panel as a shot's start frame — character and light stay consistent.

## 4. Talking scenes

- The video's own voice only in languages the model supports; check with speech-to-text.
- If you must: one short sentence, spell the brand's pronunciation, "add no other words".
- Some models invent dialogue or alter suffixes/articles ("a fix" → "to fix"); put the exact form and a "NOT …" in the prompt.
- If the brand name is misread in a language, keep it out of the spoken line; show it on screen and in the CTA instead.
- Don't ask for finger counting (wrong-hand risk).

## 5. Voice text

- Numbers, prices and dates written out as words. Play the brand pronunciation once in a one-line test first.
- Pauses: punctuation and "…"; emotion via the model's own tag syntax (e.g. `[laughs]`, `(sighs)`).
- Write to the duration (word budget in `voice.md`); don't rescue a long script with speed.

## 6. Never send to a model

- Brightness, contrast, crop, rotate, colour: do it locally.
- Long or critical text, app screens: as layers.
- Disclosure labels: a prepared PNG, overlaid last.
