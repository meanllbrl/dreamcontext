---
name: draw
description: >-
  Drawing: Excalidraw files and dreamcontext whiteboards (`dreamcontext whiteboard …`),
  and the Chat view's `dream-html` diagrams. Load BEFORE drawing a diagram, flowchart, chart,
  wireframe, mockup or (design) board. Triggers: draw, sketch, diagram, wireframe, excalidraw, whiteboard,
  çiz, çizim, diyagram, şema, akış şeması, grafik çiz, tahtaya çiz.
---

# draw

One engine (`scripts/build_excalidraw.js`, ~45 builders) draws Excalidraw files and whiteboards:
you pass data, it emits a valid board and audits it. The references hold depth.

## 1. Which part

- **A whiteboard** (`_dream_context/whiteboards/`, any `dreamcontext whiteboard` command): the loop
  below; `dreamcontext whiteboard kit` for the types; `kit --topic <name>` for one section of
  [whiteboards.md](references/whiteboards.md) (placing, widgets, agent cards, recipes).
- **A standalone file** (`.excalidraw.md`, Obsidian, a knowledge diagram, a wireframe):
  [excalidraw.md](references/excalidraw.md); [format.md](references/format.md).
- **A drawing that is only part of a Chat answer**: a `dream-html` `dc-graph` in
  the reply, [chat-html.md](references/chat-html.md). Kept ("kaydet", a board) = above.
- **A report page he opens**: `dreamcontext report new`, [report-page.md](references/report-page.md).

A number (MRR, signups, a trend) is a live `insight` widget (`whiteboard add <board> insight --ref
<slug>`), never a chart of today's values; a note is a caption.

## 2. The board loop (read a piece, never the whole board)

1. `whiteboard show <board>`: a small board whole, a big one as an outline.
2. `show <board> --section <id>` for the part you work on; the owner's selection comes as a board
   reference, or `whiteboard focus <board> --ids <a,b>`. `--all` only when you need everything.
3. Write: `draw --spec` (`--replace <section>` redraws it in place), `add`, `update <id>`
   (`--image new.png` swaps a picture).
4. Screens: `whiteboard mockup <board> a.html b.html --section <tag>` shoots and places them and
   prints each PNG path. Changed one: `mockup <board> a.html --replace <id>`, or `--refresh <id>` after
   editing its stored copy. A board agent edits a screen in its scratch folder, then `--replace`.
5. Look: `whiteboard render <board> --section <id> --out look.png`, READ it, fix, redraw.

A design board (themes, masters, copies): `skill-design/design-board.md` and
`kit --topic design-mode`; its cards change only through `whiteboard design`.
Bulk is one command, never a loop: `shift`, `update --moves`, `design show --all`, `design merge --auto-props`.

## 3. Five design rules

1. Use a builder; never hand-roll rectangles and text when one fits. A database, a figure, a
   file icon is a `piece`; a yes/no fork a flow `branch` (`kit --topic pieces`).
2. Visual first: a flow, a funnel, a device, a chart before a sentence.
3. Text for a glance: a width on every block, the conclusion first, under ~4 lines.
4. No overlap: flow with `stack` / `row` / `panel`, never hand-place.
5. A product screen is never kit boxes: HTML in the product's own styles and copy, placed with
   `whiteboard mockup` (never a browser script of your own). Kit `device`s only for a wireframe.

## 4. Never

- Never hand-write Excalidraw scene JSON: write a spec and run the builder.
- Never write a whiteboard file directly: `whiteboard draw <board> --spec spec.json` (or `--file`).
- Never open a browser to check a drawing. `render` is a layout check (pictures are crossed boxes);
  To show the owner a board, open the LIVE board (Super: `super open whiteboard <board>`; chat:
  `![board](_dream_context/whiteboards/<board>/<board>.excalidraw.md)`), never its exported pictures;
  `whiteboard export <board> --split tags --out <folder>` only for a picture that leaves the app.

## 5. Where the builder is

`.claude/skills/draw/scripts/build_excalidraw.js` (libs in `scripts/lib/`):
`node .claude/skills/draw/scripts/build_excalidraw.js spec.json --out boards/x.excalidraw.md`.
A whiteboard needs neither: `whiteboard draw --spec` runs the same builder.
