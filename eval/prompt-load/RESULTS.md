# Prompt load: before / after (talimat-yuku, criterion 4)

## 2026-12-19: the install branch against the installed cut 10ca0c092

Base: the installed cut `10ca0c092` (`/tmp/talimat-yuku/base1219`); after: `super/kurulum-talimat-yuku`
at `6cd5dcc09` (with fix/kirmizi-testler and fix/related-koruma). Both rendered with the same
composer, whose event scenarios now register live child chats (`177e6802c`): a note carries the
child's Question, Options and last reply as the live server writes it, so event turns are larger
than the 10 Dec table on both sides. Tokens are chars / 3.3.

| turn kind | before chars | before ~tok | after chars | after ~tok | delta |
|---|---:|---:|---:|---:|---:|
| Main Super event turn (server note + hook) | 4984 | 1510 | 1537 | 466 | -69% |
| Main Super event turn, awaited result (note + hook) | 6659 | 2018 | 1882 | 570 | -72% |
| Main Super event turn, mixed batch (note + hook) | 7488 | 2269 | 2711 | 822 | -64% |
| Member Super event turn (note + hook) | 4944 | 1498 | 4555 | 1380 | -8% |
| Super owner turn, Mac (hook) | 1131 | 343 | 1075 | 326 | -5% |
| Super owner turn, phone-bound, first of session (hook + telegram-turn block) | 1131 | 343 | 6014 | 1822 | +432% |
| Large recap, 220 children (note) | 38975 | 11811 | 2067 | 626 | -95% |
| Normal / Develop owner turn (hook) | 3241 | 982 | 2153 | 652 | -34% |
| Task notification (hook) | 1131 | 343 | 1075 | 326 | -5% |
| Session start (hook) | 3201 | 970 | 3124 | 947 | -2% |
| Super system prompt (surface + Super) | 56572 | 17143 | 49726 | 15068 | -12% |
| Develop system prompt (surface + Develop) | 22581 | 6843 | 22581 | 6843 | 0% |

Targets: main Super event turn <= 700 tok met for a single result (466 / 570); the mixed batch is
822, over by the child's question, options and last replies (data lines, identical on both sides),
its instructions alone being under the target. Large recap 626 (<= 1,500), normal owner turn 652
(<= 2,000). The phone-bound first turn grows by the Telegram block that left the system prompt (once
per session, then a pointer).

## 2026-12-10: against ac3a775cf

Rendered with `scripts/prompt-load/compose.ts` on base `ac3a775cf` (`tmp/prompt-load/base`) and on
`super/talimat-yuku-dev` after C1-C7 and the C4 fix (`tmp/prompt-load/current`, dist built from
2689e4afc: finished turns keep the `always` and hot rule lines again, +207 chars), then
`node scripts/prompt-load/render.mjs <base> <current>`. Per-section sizes: `ledger.json`.
Tokens are chars / 3.3.

| turn kind | before chars | before ~tok | after chars | after ~tok | delta |
|---|---:|---:|---:|---:|---:|
| Main Super event turn (server note + hook) | 4784 | 1450 | 1385 | 420 | -71% |
| Main Super event turn, awaited result (note + hook) | 6417 | 1945 | 1523 | 462 | -76% |
| Main Super event turn, mixed batch (note + hook) | 6798 | 2060 | 1904 | 577 | -72% |
| Member Super event turn (note + hook) | 4787 | 1451 | 4398 | 1333 | -8% |
| Super owner turn, Mac (hook) | 1131 | 343 | 1075 | 326 | -5% |
| Super owner turn, phone-bound, first of session (hook + telegram-turn block) | 1131 | 343 | 6014 | 1822 | +432% |
| Large recap, 220 children (note) | 38975 | 11811 | 2067 | 626 | -95% |
| Normal / Develop owner turn (hook) | 3149 | 954 | 2073 | 628 | -34% |
| Task notification (hook) | 1131 | 343 | 1075 | 326 | -5% |
| Session start (hook) | 3301 | 1000 | 3168 | 960 | -4% |
| Super system prompt (surface + Super) | 52974 | 16053 | 46430 | 14070 | -12% |
| Develop system prompt (surface + Develop) | 20788 | 6299 | 20788 | 6299 | 0% |

## Targets

| target | result |
|---|---|
| Main Super event turn <= 700 tok | met: 420 / 462 / 577 |
| Large recap <= 1,500 tok | met: 626 |
| Normal owner turn <= 2,000 tok | met: 628 |
| Super system prompt ~45,000 chars (K7) | missed by ~1.4k chars: 46,430 |

## Misses, explained

- **Super system prompt, 46,430 vs ~45,000 chars.** Two blocks were kept on purpose: the
  model/effort table (the owner set it and `super-model-map` pins it; the plan's shorter variant
  is what remains) and the Show behaviour lines (never say "shown" when skipped or queued, never a
  board export PNG, `owner_layout`/`owner_sized`). Every lookup paragraph that could move went
  verbatim to `skill/references/super-orchestration.md` section 8. The prompt is 6.5k chars below
  base even after taking in the event rules C1 moved out of every note.
- **Phone-bound first owner turn, +432%.** By design (C2a): the Telegram rules left the system
  prompt (paid on every turn of every Super) and ride a `<telegram-turn>` block only on a turn
  that can reach the phone, in full once per session and after each compaction, as a short pointer
  after that. One full block (~4.9k chars, ~1,500 tok) is the plan's figure.
- **Member Super event turn, -8% only.** By design (K8): member Supers do not hold the main
  briefing's Events section, so their notes stay full.
- **Develop system prompt, 0%.** Out of scope: the cuts target the Super, event notes and hooks.
