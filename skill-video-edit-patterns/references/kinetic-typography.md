# Kinetic typography (faceless motion-graphics ad)

One voice-over; every spoken word appears on screen (headline + word-synced caption + punch words + infographics).
The script is the storyboard.

## Pipeline (order fixed)

`brand profile → script → voice (TTS with word timestamps, one call) → scene plan → validate → render → mix → QA`

- Brand profile: icon/logo, accent colour (sampled from the logo), product image, banned words, CTA text per language.
- Always a **fresh, clean TTS** — never lift a VO out of an old ad (stem separation leaves music residue). For a human
  recording, force-align it to the script to get word times.
- The plan validator rejects any on-screen word not in the VO and any number not spoken or listed in approved `facts`.
- Render → mix (music + SFX) → −14 LUFS / −1 dBTP → contact sheet → critic pass → at most one re-plan.

## VO copy rules

Structure, in order:
1. **Hook** (1–2 sentences, ≤ 3 s spoken) — relatable pain · open loop · contrarian story · big number. Name the flavour.
2. **Mechanism** (3–5 short sentences) — one claim per sentence, each one *drawable* (a ring of people, one thing becoming many,
   a switch turned on, a result picked, a number landing).
3. **Proof** (1 sentence, 1–2 numbers) — only approved facts.
4. **CTA** (2–3 words) — "Try <Brand>." Nothing after it.

- 60–85 words in English (≈ 25–35 s). Other languages: same sentence count, written natively (German/French run 20–30 % longer, CJK shorter).
- Sentences ≤ 12 words; payload word last; repeat the core noun.
- Never: numbers not in the facts, banned words, competitors, guarantees, "go viral overnight"-type promises,
  stage directions/emojis/hashtags/brackets (TTS reads them).
- English numbers as digits ("40") — on-screen numbers come from VO tokens. Spell out only where the voice mispronounces digits, and list the digit form in facts.
- Variations change ONE axis: hook flavour · proof number · mechanism metaphor · 1st vs 2nd person. Reordering sentences is not a variation.

## Scene plan

Each scene: `id`, `type`, `from_word` (index of its first VO word, strictly increasing), `params`. A scene lasts until the
next scene's first word (−0.1 s). Params ending in `_at` are word indices inside the scene: the animation fires on that word.
Accent words wrapped in `*asterisks*` render in the accent style (e.g. yellow serif italic).

| type | for | key params |
|---|---|---|
| `headline` | hook cover, sentence with no better picture | `lines[1-4]`, `accent_at`, `icon` |
| `kinetic_words` | 1–3 punch words slammed on their beat (they ARE the caption) | `words[{text, at, style}]`, `page: dark\|accent` |
| `steps` | spoken list / recap | `title`, `items[{text, at}]` 2–4 |
| `before_after` | old way vs new way | `before`, `after`, `strike_at`, `after_at` |
| `counter` | one hero number | `value`, `prefix`, `suffix`, `label`, `count_at` |
| `ring_gauge` | a percentage | `percent`, `fill_at` |
| `bar_chart` | 2–5 compared values | `rows[{label, value, highlight}]`, `grow_at` |
| `versus` | A vs B | `a{value,label,at}`, `b{…}` |
| `line_chart` | growth / stall | `shape: up\|flat\|up_late`, `draw_at` |
| `stat_card` | dashboard / result proof | UI labels, `value`, `breakdown[]`, `count_at` |
| `icon_grid` | "k out of 100 people" | `k`, `total`, `mode: drop\|highlight`, `at` |
| `dot_ring` | who it reaches (inner vs outer ring) | `highlight`, `light_at` |
| `multiply_grid` | one thing becomes many (≤ 40 tiles) | `count`, `multiply_at`, `winner_at` |
| `toggle_ui` | a setting switched on + button pressed | UI labels, `toggle_at`, `press_at` |
| `cta` | end card, always last | `button_at` |

Text fields may only use VO words; UI chrome labels (the platform's own screen labels) may be written freely in the video language.

### Storyboard rules

- Scene 1 is the cover: the hook sentence readable on frame 0, ≤ 3 lines, not mid-animation.
- One sentence → one scene; split a long sentence only at a comma. Scenes 1.5–4 s, never < 0.8 s, avoid > 6 s.
- Pick the scene whose picture **is** the claim: numbers → counter/gauge/versus/stat card; reach → dot ring; one-into-many →
  multiply grid; turn on/press → toggle; used to/now → before/after; recap → steps; else headline + icon.
- 2–4 kinetic-word beats per ad on the most emotional short phrases; never two kinetic scenes back to back; at most one accent page in a row.
- One accent phrase per headline. Never the same scene type more than twice in a row. Last scene is the CTA, starting on "Try".
- Theme (dark vs light/cream) is a valid test variable; both work.

## Motion recipes (GSAP-style, seek-safe)

| Technique | Recipe |
|---|---|
| Headline rising from a mask line | container `overflow:hidden`, `yPercent 112→0`, expo.out |
| Pop from zero | `scale 0→1`, `back.out(2.2–3)` |
| ×1→×3→×9→×27 counter + cards multiplying | stacked counters + `set`; cards staggered ~0.011 s by distance from centre |
| Orbiting ring | tween a proxy angle; set cx/cy in `onUpdate` (seek-safe) |
| Cursor tapping UI | tween cursor x/y, press `scale 0.82`, ripple ring |
| Counter + ring gauge | tween a proxy number + `stroke-dashoffset`; 60 tick marks light in order |
| Colour-block slam | full accent page + one word `scale 2.3→1` power4.out |
| Overflow → shrink into next scene | tween `clip-path: inset(... round R)` to the next scene's card rectangle |

Animate from proxies and timeline positions, never from wall-clock or `requestAnimationFrame`, so any frame can be rendered in isolation.

## Layout numbers (1080×1920)

- Headline: x 80, from y ~352; heavy geometric sans ~92 px, −0.035 em tracking; accent in a serif italic at ~1.22 em.
- Index line top-left in mono ~26 px ("03 / 07") with a rule; small HUD top-right; crop marks at y ~246 / 1652.
- Caption: centred at y ~960; when the graphic sits in the middle, move it to y ~1330–1590 for that scene.
- Fonts per script: a Latin display font for Latin; Noto Sans for Cyrillic/Greek/Vietnamese; Noto Sans Arabic/Hebrew (RTL);
  Noto CJK / Thai for ja/zh/ko/th. Script detected from the text.

## Audio numbers that work

VO −16 LUFS · music bed pre-levelled −16 LUFS, then ≈ 12–14 dB below the voice while speech runs (gain ~0.2) · SFX stem ≈ −27 LUFS ·
music drop on the first brand mention · final two-pass loudnorm −14 LUFS / −1 dBTP.

## QA

- Lint/layout check of the composition; mark intentional overlaps/overflows explicitly so the checker doesn't flag them.
- 12-frame sheet (`select='eq(n\,15)+eq(n\,54)+…',tile=6x2`), score /10, fix the worst three.
- Single-frame jumps: consecutive-frame difference > 3× the neighbour median → check whether the cut is intended.
- When one scene changed, diff old and new renders frame by frame and report the changed range.
