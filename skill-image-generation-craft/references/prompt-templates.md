# Prompt templates that landed first time

Variables in `<angle brackets>`. Keep the structure; change the variables.

## 1. Scene still — presenter into a reference scene (image edit model, high quality, 1088×1920, png)

`image_urls = [presenter.png, scene_ref.jpg]` — order matters: 1 = identity, 2 = scene.

```
Image 1 is the PERSON reference (identity only). Image 2 is the SCENE reference (everything else).
Recreate Image 2 exactly: <environment in one sentence: couch, wall, shelf, plant, floor>, same static frontal camera,
same lens, same framing, same light direction but brighter, soft key light on the face, same seated pose and hand gesture.
Replace only the person: they become the person from Image 1 — same face, <hair>, <facial hair>, <skin>, <eyes>,
wearing <outfit>. No glasses, no lapel mic.
Remove every overlaid caption and subtitle completely; no added text on the image.
Photorealistic vertical UGC video still, shot on a modern phone, natural daylight, clean exposure,
true-to-life skin texture with pores, no film grain, no noise, no heavy color grade, 9:16.
```

Add-ons when needed:
- A third-party logo on a wall/monitor → `The monitor screen is completely plain white with nothing on it — no logo, no text.` Composite the real logo locally afterwards.
- A visible phone screen → specify its content and language from the start: `The phone screen shows <screen> in English, dark mode: "<title>", tabs "<a>", "<b>"`.
- Hands-only B-roll → `Image 1 is the PERSON reference (skin tone and sleeve only).`
- Background screens → `screens show only blurred grey interface bars, no readable words.`

## 2. Talking set still (text-to-image)

```
Vertical 9:16 UGC selfie-style video still, phone propped on a coffee table, 70mm look. <Name>, <age>-year-old <nationality> <gender>,
<hair>, <skin>, <eyes>, <jewellery>, wearing a plain <colour> <garment> with no text or logo. <They> sit on a <colour> couch in a bright
<city> apartment living room, leaning slightly toward the camera, <expression>, mouth closed, hands resting together. Behind: <2-3 objects>,
a window with soft natural daylight from the <side>. Head in upper third of frame, chest-up framing, empty space above and around
the head for captions. Shot on a modern phone, natural daylight, clean exposure, true-to-life skin texture with pores, no film grain,
no noise, no heavy color grade, no cinematic teal. Exactly one person, no text anywhere in the image.
```

Matching B-roll still (edit model, `image_urls=[set_still]`):
```
Image 1 is the PERSON reference for <Name> only (same face, same hair, same <outfit/jewellery>).
New scene, vertical 9:16 candid phone photo, 70mm look, eye level: <place, light, one local detail>. <action>.
Face clearly visible, head in upper half of frame. Shot on a modern phone, clean exposure, true-to-life skin texture,
no film grain, no heavy color grade. Exactly one person, no text, no logos.
```

## 3. Talking clip (image-to-video with native speech, 9:16, audio on)

```
Static locked-off phone camera, the camera does not move or zoom for the whole clip. The <woman/man> on the couch talks straight
to the camera in natural native <language/accent>, a <warm> voice in <age range>, <emotion>, <one small gesture>.
<They> say in <Language>: "<line>" [The word 'X' is pronounced … NOT …]
Quiet room tone only, no music, no other people, no text or captions.
```
Negative (if supported): `blur, distort, low quality, text, captions, subtitles, music, extra people, camera movement`.

- Duration ≈ word count / 2.6 s, rounded up (3–8 s); trailing silence is trimmed in the edit anyway.
- Voice consistency across clips: generate the first clip without a voice reference, create a voice from it, reuse that voice id for the rest.
- Never put stage directions inside the spoken line.

## 4. Silent B-roll (image-to-video, 9:16, 720p, 3–4 s, audio off)

```
<Shot type>: <one action — typing / nods and smiles / laughs and turns head>, very slight natural handheld drift, no zoom, <light>.
<Screen/wall> stays unchanged / plain with no words. Lips closed. No new people, no phones, no text, no music.
```

## 5. Cinematic portrait for a text overlay (text-to-image, 9:16)

```
Dramatic cinematic vertical portrait, photoreal, dark low-key lighting, shallow depth of field.
<CHARACTER: nationality, age, skin, hair, facial hair, clothing — no costume, no folkloric dress>.
Staring straight into the camera with quiet intensity.
Atmospheric haze, floating glowing embers and drifting dust motes around them.

LIGHTING AND COLOR: hard warm amber key light raking from the left, deep petrol-blue and dark teal shadows filling everything else.
Palette strictly petrol blue, dark teal, charcoal black, with amber and soft orange accents only on the face and the embers.
NO red, NO crimson.

FRAMING — strict: tight portrait, head and shoulders large and dominant but entirely in the UPPER 45 percent of the frame.
The TOP of the head fully visible with clear empty dark space above it — never touching or cropped by the top edge.
Below the shoulders the frame falls into a continuous, smooth, low-detail petrol-blue to near-black haze, darker toward the bottom:
no hard stop, no horizon, no object, no table, no visible edge. Full bleed to all four edges, no frame, no vignette border, no letterbox bars.

ABSOLUTELY NO TEXT: no letters, words, numbers, captions, logos, watermarks, signage or typography anywhere.
```

Why each line: `UPPER 45 percent` keeps text off the face · `TOP of the head fully visible` stops top-edge crops ·
`continuous … no hard stop` (saying "empty" makes models frame-crop) · `full bleed` stops framed/windowed backgrounds ·
`ABSOLUTELY NO TEXT` (models write prompt words into the image) · `no costume` stops cultural cliché.

## 6. Motion-only prompt for a still (8 s, silent)

```
The camera holds still. <Subject> slowly lowers their chin, then lifts their eyes back to stare directly into the lens.
They breathe slowly, chest rising once. A single slow blink. The embers and dust drift gently upward and sideways; the haze shifts softly.
Nothing else moves. No cuts, no camera movement, no zoom, no speech, no text appearing.
```
Describe motion only — the still already is the scene. Zoom belongs in the edit, where you can check the framing pixel by pixel.
