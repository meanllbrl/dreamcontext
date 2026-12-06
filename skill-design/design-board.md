# Design board: masters and the copies that follow them

Load when the board is a design board (marked `kind: design`, the "Design" badge; the board brief
names it), or when the owner asks for a design system, components, a theme, "like Figma". The CLI
reference is the CLI's `whiteboard kit --topic design-mode`. The compliance rules in `SKILL.md`
apply to every master you write.

## What it is

A design card is an HTML card with one role. A **theme** holds tokens (`primary`, `bg`, `dur-fast`
...); a dark theme `extends` the light one and overrides only what differs. A **master** is your
HTML that reads tokens only (`var(--primary)`), with `{{props}}`, variants, states and a UX note.
An **instance** (`use`) names a master, a variant, props, a theme and forced states, and has no HTML
of its own: it is drawn from the board's current master and theme, so fixing a master or a token
fixes every copy at once. Change design cards only through `whiteboard design`; quick
edit and `whiteboard update` leave them alone.

## Order of work

1. **Theme first.** `design init <board> --lang tr` with `--theme-file` (and `--dark-file`) mapped
   from the product's real tokens (its CSS variables). Missing standard keys are filled from the
   preset; ask the owner what feel they want (calm, playful, dense) only when the product has none.
2. **Presets first, never from scratch.** `init` places frames (`frame-desktop`, `frame-phone`,
   ...) and atoms (`button`, `chip`, `input`, `segmented`, ...). Override a preset with the
   product's look under the same name; add only what the product has and the presets lack.
3. **Atomic levels.** atom → component → screen; a frame wraps a screen through `<dc-slot>`.
   - One master per job. Two look-alikes with different jobs are two masters.
   - States are variants and `states`, never copies (`lesson-card` with `variant` done/absent, not
     `lesson-card-done`).
   - A screen composes instances only (`<dc-use master="lesson-card" variant="done" title="...">`),
     never pasted markup.
   - Tokens live only in themes; a literal colour or duration in a master is reported.
   - Dark is a theme, never a copy: `use --theme light,dark` places both.
4. **A scrolling screen is ONE tall frame** (owner: "eğer dikey kaydırma alanı varsa mutlaka uzun
   olmalı ki tekseferde görebiliyim"). Give a screen its device `size` (`[390,844]`,
   `[1440,900]`) and lay it out to fill the frame: top bar, a middle that holds the content, bottom
   bar (`display:flex;flex-direction:column;height:100%`, the middle `flex:1;min-height:0;
   overflow:auto`). Every write measures it in a browser: content taller than the device height
   grows the card to one tall frame, device width, bars at its very top and bottom; a screen that
   fits, a sheet, a dialog stays at device height. Never split a screen into a "continued" piece,
   never stretch the frame by hand. Growing moves only what sits below the card in its own column.
   `design list` names a clipped screen as a problem; `design fit <board>` repairs a board.
5. **Every state on the sheet.** An interactive master gets a states sheet: `design use <board>
   button --state default,hover,pressed,focus,disabled,loading`.

## Interaction

- Declare `states` in the meta block and write the selector pair for each: the live one
  (`:hover`, `:active`, `:focus-visible`) and the frozen one (`[data-dc-state~=pressed] > .x`).
- Motion uses tokens only: `var(--dur-fast)`, `var(--ease-standard)`, `var(--press-scale)`.
  No endless animation outside a loading state; reduced motion is respected by the shell.
- Every interactive atom and component carries a UX note (`--ux` or `ux` in the meta): what it
  does when pressed, how long, what feedback. Read it when you build the real screen.

## The edit loop

1. `design list <board>`: themes, masters by level, instance counts, problems.
2. `design show <board> <name> --raw > m.html` (a master as a file: meta block, then HTML).
3. Edit the file. A master source:

   ```html
   <script type="application/json" data-dc-master>{"level":"atom","states":["default","pressed"],
   "props":{"label":"Save"},"ux":"Presses down in dur-fast"}</script>
   <button class="b">{{label}}</button>
   <style>.b{background:var(--primary)} .b:active,[data-dc-state~=pressed] > .b{transform:scale(var(--press-scale))}</style>
   ```
4. `design master <board> <name> --file m.html --shot`, then READ the PNGs it prints (only the
   sections the change reaches). A token: `design token <board> primary=#0a7 --shot`.
5. `design list <board>` again: the write held and no new problem.

## Comments on a design board

`comments list <board> --ids` shows each pin with its design line. `design pick <board> <comment>`
names what is under the pin (`lesson-card/done` inside `week-screen`) and crops it. Fix at the
right level: a colour is a token, a shape is the master, one screen's content is that screen. Reply
in text with what you changed; never resolve a comment (the owner does).

## Never

- Never copy a master's HTML into a screen or another master.
- Never write a design card with `whiteboard update`/`add --html`; never edit the board file.
- Never draw a product screen from kit boxes; a guest on a live link sees the same cards.
