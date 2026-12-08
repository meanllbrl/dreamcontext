---
name: image-generation-craft
description: Craft and discipline for AI image, video and voice generation in creative work — cost card before any paid call, attempt limits, edit instead of regenerate, piecewise video repair, prompt lock lines, keeping text out of the model, layered composition, model choice by task, and a generation log. Read before the first paid image, video, voice or music generation.
version: "1.0"
---

# Generation craft — right tool, right cost, first-time-right prompts

**In a dreamcontext project the result lives in Studio**: register it, add each fix as a new version, and propose any paid generation there (`dreamcontext studio gen propose`: the owner's click on its cost card spends). Read the design skill's `studio.md` first.

Applies to every generation provider and model (image, video, voice, music, analysis). Other skills that call a
generator (`video-remotion`, `video-edit-patterns`) follow these rules too.

**Principle: quality first.** The delivered piece is final quality. This skill only removes *waste*: regenerating
what could be fixed, paying for unused seconds or resolution, the wrong default parameter, a looping agent.
The user decides; your job is to put the total cost and the options in front of them before spending.
Advise like a colleague, not an auditor; if they pick the expensive option, produce it without argument.

## 1 · Cost card, then approval

Before any paid call show a plan and wait for an explicit yes ("yes / approve / go / the cheaper one").
Silence, "let's see", "try it" are not approval.

```
Generation plan — needs your approval
| # | What | Provider · model · settings | Qty | Unit | Total |
|---|------|-----------------------------|-----|------|-------|
| 1 | Hero still 9:16 | <image model> · high · 1088×1920 | 1 | <unit price> | <total> |
| 2 | 5 s clip | <video model> · 720p · audio off | 1 | <per-second> | <total> |
| 3 | 30 s VO | <TTS model> · ~450 chars | 1 | <per 1K chars> | <total> |
Total: <expected> · with one retry each: <upper bound>
Alternative: row 2 with <model B> at <price> (what changes: resolution / motion / speech).
Approve? (yes · the alternative · change)
```

- Price source order: the provider's billing history → the provider's price page → a cost-estimate endpoint. Estimators often
  ignore video resolution; take per-second prices by resolution from the price table. Unknown price → say "price unknown", never guess.
- Two numbers: expected total (one try each) and upper bound (one retry each).
- Approval is per plan. A new card when model, quantity, duration, resolution or quality changes, an item is added,
  spending would exceed the approved amount, or the attempt budget is used up.
- A spending ceiling from the user ("up to X without asking") is approval for this job; print the running total after each step and stop at the ceiling.
- After every paid call, one line: `Spent: <amount> · approved: <amount>`.
- Free calls (schema reads, price estimates, status/result fetches, voice listings, stock search) need no approval.

## 2 · Before generating

- **Look for what exists first:** the project's asset folder, its `generation.json`, the user's library. Reuse or fix it.
- **Read the model's schema once** and pass every parameter that drives cost or result **explicitly**: count 1, aspect ratio,
  resolution, duration (the shortest that does the job), audio on/off, model. Defaults are often wrong or expensive
  (16:9 instead of 9:16, 8 s instead of 4, 1080p instead of 720p, audio on, an old TTS model, an English default voice).
- **Lock the prompt** (`references/prompt-locks.md`): a lock line at the end, no transformation verbs in video, every shot described on its own.
- **Text:** get on-image text approved first, give it in quotes. Long or critical text, UI screens, legal labels: never draw them with the model — add as a layer.
- **Claims:** the on-screen promise must match the landing page/product. No guarantees, "free", unproven health/income/expert claims, before/after.

## 3 · While generating

- **Edit, don't regenerate.** Use an edit model: "change only X, keep everything else identical". One change per call.
- **Attempt budget:** max 3 paid attempts per asset. After 2 misses don't repeat — change approach (add a reference, switch to edit, switch model) and ask.
- **Submit once.** Never build your own polling loop and never resubmit the same job: every submission is a new bill. One status check per look.
- **Errors:** 5xx → stop and report. 422/parameter → fix against the schema, retry once. Content policy → rephrase once, then ask.
  "Model not found / no billing" on an old id → find the current id, re-check price; same plan → one resubmit, changed price → new card. Max one automatic retry.
- **Upload local files once**; pass public URLs; don't push large files as base64.
- **Speech inside generated video** only in languages the model supports; always transcribe the result — if it isn't word-for-word, mute and use a separate VO (+ lip-sync if the face talks).
- **Don't open generated media in the chat** (it eats context); give the path.
- **No loops.** A batch is one plan card.

## 4 · Video: generate in pieces, repair in pieces

- Plan 3–5 s shots, each from an approved still; join in the editor. Never generate the whole ad in one call.
- Fix only the broken part, narrowest first: (1) regenerate that shot with the same still + same prompt + the change,
  (2) bridge last good frame → next good frame with a first/last-frame model, (3) cut those seconds and run a video-edit model, (4) extend.
- Audio, text, music, captions, logos and labels never require regenerating video — do them in the editor.
- Generate at 720p, edit, then upscale the **text-free** cut to 1080×1920 once; overlays go on last.
- Full regeneration only when the idea or motion is wrong throughout, or the user asks — with a new card showing the piecewise price beside it.

## 5 · Delivery and log

- Download finals immediately (provider links expire in days).
- Append every call to `generation.json` in the project: provider, model, prompt, references (and their roles), parameters, seed,
  request id, output file, cost. A single-scene redo takes its prompt from here, adds only the change, and reuses the same reference → consistent character.
- Write the new file beside the old one (`k3-v2.mp4`); reverting is free.

## 6 · Model choice

The user's named model wins; put a cheaper equivalent beside it on the card, never switch silently.
For video with no model named, offer 2–3 options with price and the one-line difference. Task → approach tables:
`references/image-recipes.md`, `references/video-generation.md`, `references/voice.md`.

The model landscape changes monthly. When your notes are more than ~30 days old, check (free) for a newer version of the same family,
read its schema and price, and list it on the card as "newer: X, price Y, untested here". Never spend money to learn a model.

## Files

- `references/prompt-locks.md` — lock lines and rules that make prompts land first time
- `references/prompt-templates.md` — tested templates: scene still, presenter swap, talking clip, silent B-roll, overlay portrait, motion-only
- `references/image-recipes.md` — image task → approach, parameters, layering, measurements
- `references/video-generation.md` — video task → approach, default traps, piecewise repair table, model-specific prompt shapes
- `references/voice.md` — VO, word budgets, pronunciation, music and SFX generation
