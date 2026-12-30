# Design board: masters and the copies that follow them

Load when the board is a design board (marked `kind: design`, the "Design" badge; the board brief
names it), or when the owner asks for a design system, components, a theme, "like Figma", or a
screen design with reusable parts: then make one (`whiteboard create`, then `design init`). The CLI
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
3. **Atomic levels.** atom → molecule → organism → screen (an older `component` reads as molecule); a frame wraps a screen through `<dc-slot>`.
   - One master per job. Two look-alikes with different jobs are two masters.
   - States are variants and `states`, never copies (`lesson-card` with `variant` done/absent, not
     `lesson-card-done`).
   - A screen composes instances only (`<dc-use master="lesson-card" variant="done" title="...">`),
     never pasted markup.
   - Tokens live only in themes; a literal colour or duration in a master is reported.
   - Dark is a theme, never a copy: `use --theme light,dark` places both.

## One real part, one master

A part of the product (the side menu, the phone tab bar, the "+" button, the page header, the logo)
is ONE master, on one board. Everything that varies is a setting of that master, never a second one:

- **Theme**: never a master. No `-dark`, `-light`, `-koyu`: place it with `--theme dark`.
- **Screen width**: the instance's `--size`, or a variant when the layout really changes
  (`nav-arti`, not `nav-arti-390` and `nav-arti-1440`).
- **Audience, page, state** (bireysel/kurum, Finans/Öğrenciler, open/narrow): a variant or a prop
  (`page-header --variant finans`, `--prop title=Finans`), not a master per page.
- **A change to a screen he has seen** is written on that screen's own master, never as a second
  variant: the version before it is kept, and his card then shows Before and After. Show it by name
  (`super open studio <flow>/<screen> …`, in a chat `present <flow>/<screen> …`), never the whole board.
- **Try-out rounds and options**: the round the owner picks updates the master in place. Options
  not picked and older rounds go to an archive board, never into the library. Make one with
  `whiteboard create "<name> · archive" --design`, then `design archive <archive> --of <board>`: the
  duplicate checks skip a marked archive (an unmarked one is checked like any board).
- **The real asset wins**: when the real part exists (the real logo master), use it; never keep a
  placeholder (a "T" box) beside it.

Before writing a NEW master, `design list <board>` (and the library's) and look for the part. The
CLI checks it too: `design master` refuses a new name that shares a stem with an existing master
(a theme, width, device or round suffix), names a theme, or has almost the same HTML, and prints
the master to extend. Extend that one (add the variant to its meta block, `design master` it, then
`design use ... --variant v`). Pass `--new` only when it truly is another part.

`design list` ends with **Possible duplicates** (groups by name stem and by almost-the-same HTML,
theme-named masters, unused ones), and `doctor` reports the same per board. HTML joins masters
only when every pair in the group is alike, compares the drawn markup (not a pasted stylesheet),
and skips screens (a screen is matched by name only). A bare number is a step (`yol-1`, `yol-2` are
two steps; `yol-1-390` is step 1 at another width). The suggested keep is a real part over a
stand-in logo (a letter in the brand slot); a group of stand-ins names the real logo master to nest
instead. Fold a
group with `design merge <board> <keep> <drop…>`: it previews by default (every use it will re-point,
on this board and on every board using it as a library), refuses what it cannot map (add the
variant to `<keep>` first, or `--map drop=variant`), and with `--apply` copies the dropped masters to
an archive board, re-points every use (a `-dark` copy gets `--theme dark`), then removes them.
Masters whose HTML differs fold with `--auto-props` (texts and attributes become props, a
one-sided part a show/hide prop, each drop a variant; what cannot fold is skipped with its
reason): never write your own diff script. Bulk work is one command: `design show <board> --all
--raw --out <dir>` dumps every master, `whiteboard shift <board> --below <y> --dy <n>` makes room,
`whiteboard update <board> --moves moves.json` re-lays out many elements in one write.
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

## The Design tab: one system, its flows

A project has ONE design system board and one board per flow; the Design tab shows them as a tree
(Theme, Components by level and folder, Screens by flow and group) with a live prototype. Use the
`design` verbs here, never `whiteboard design`, for these boards. Start with `design status`.
- No system yet: `design system init`. A new flow: `design flow create "<name>" --design "<Design>"`
  (it takes the system's theme and sits in that design as a section; without `--design` it goes in
  the project's one design, and with several it is refused). An existing board: `design role <board>
  system|flow` (`--design` for a flow outside every design).
- **A product screen is never a Studio image**: every app page (designed, or a capture of the real
  app) is a screen in its design and section. A capture is a **picture screen**: `design master
  <flow> <screen> --picture shot.png [--picture-dark dark.png] [--device desktop] [--title "…"]`
  (1170 px wide is read as 390 @3; a long capture scrolls inside the phone frame). A rewrite keeps
  its links and its other theme; a new light picture at another size needs `--picture-dark` or
  `--no-dark`. A screen you DESIGN stays HTML from the system's parts, never a picture.
- **One design = one folder**: Studio Home shows a folder of flows as ONE design, its flows as
  sections inside it (a sub-folder labels its sections). Keep every flow of a design in its folder.
- **A plan mockup is never a flow**: draw it with `whiteboard design init <board> --theme-from
  <system>` and NO role, outside the design's folder; never `design role <board> flow` (that puts
  it on the owner's Home as a design).
- **A design board is a design by its type** (`kind: design`): one without `design-role` (a copy,
  a move, a sync) still reads as a flow when it sits in the folder its system (or a written flow)
  sits in, or as the system when the flows' `theme-from` names it; elsewhere it is no flow.
  `design repair` (`--dry`) writes those roles down; it only adds the key, never deletes.
- **Reusable parts live in the system**: `design master <name> --file part.html --level
  atom|molecule|organism`, then `design folder <name> "<Flow>"` (folder = the flow it came from,
  two levels at most). Writing an atom, molecule, organism, theme or token to a flow is refused,
  naming the system command.
- **Screens live in their flow**: `design master <flow> <name> --file screen.html --level screen`,
  then `design screen <flow> <name> --group "<Group>" --step <n>`. A variant of a screen master is
  its own screen (`--variant done`), drawn light and dark as one screen.
- **Never overwrite a screen blind**: every `design master` write keeps the screen it replaces as
  `vN`. `design version list <flow> <screen>`, `design version restore <flow> <screen> <n>` (the
  current one is kept first, so a restore is undoable).
- **One frame per screen, device layouts inside it**: the desktop (or tablet) layout of a screen
  is `design master <flow> <screen> --file desk.html --device desktop`, never a second `ekran-d-*`
  screen. Old twins by name (`ekran-d-x` beside `ekran-p-x`): `design device fold <flow>` (`--dry`;
  `unfold <flow> <master>` undoes). A screen without a desktop layout shows its phone layout at
  Desktop, never stretched.
- **Prototype links**: any element with `data-go="<master>"`, `"<master>:<variant>"`,
  `"<flow>/<master>"` or `"back"` is a hotspot. A component that links takes a prop:
  `data-go="{{to}}"`, declared with an empty default so an unlinked use is no problem.
  Wire one without rewriting the HTML: `design link add <flow> <screen> <selector> <target>`
  (selector `#id`, `.class`, `tag`, `[attr=value]`, combined, or `text=<its text>`; `--nth <n>` when
  it matches several). `design links <flow>` lists every link and the broken ones first; fix those before you finish.
- **A link is checked when written**: a target that is no screen is refused, naming the nearest
  ones, so draw the target first (a hand-written `data-go` stays the way to point at a screen not
  drawn yet; `design links` reports it broken until then). A target in an old section (`…/Eski`)
  from a current screen needs `--old`.
- **A picture screen links by box**: `design link add <flow> <screen> <target> --area x,y,w,h` (the
  picture's own pixels; `--layout desktop` for its desktop layout); `design link rm <flow> <screen>
  --area <n>`.
- **Every nav part links, once, on the part**: mark it `design nav <part>`; link its items on the
  system (`design link add <system> <part> text=Takvim <flow>/<screen>`), and every screen using it
  follows. A part whose roles lead to different pages links per variant (`--variant kurum`,
  `--variant default` for its own). `design status` names a nav part that leads nowhere
  (`nav-unlinked`).
- Opening a flow goes straight to side-by-side review. Screens jumps to a screen, Parts lists the components used here, Theme opens the design tokens and Present starts the prototype. One send can include comments on different screens.
- Review starts with comments folded. Comment (C) opens the panel for marking, and a pin opens its thread. Folding keeps drafts. The badge counts open comments across the flow.
  Match each comment's card ID to its screen, variant, theme and device with `design status --json`.
  Read the whole batch before changing shared parts. Answer each thread and leave resolution to the owner.
- The owner comments on a screen in the prototype; the comment lands on the flow board under that
  screen's card, with the size it was left at (Phone, Tablet, Desktop). Read with `comments list
  <flow> --ids`, fix at the right level, reply in text.

## Libraries: one master, many boards

Shared parts (top bar, buttons, menus) live on ONE design board and every other board uses them
as `<library>/<master>`: `design use <board> ui-kit/nav-bar`, `<dc-use master="ui-kit/nav-bar">`.
- It draws in the using board's theme; write library masters with tokens only.
- A library may use another library: build atomic as a CHAIN of boards, Tokens (themes only) ->
  Atoms -> Molecules -> Organisms -> screen boards. A molecule nests `<dc-use master="atoms/button">`,
  an organism `molecules/row`, a screen places `organisms/card`; fix the atom once and every
  molecule, organism and screen drawing it changes. The chain goes one way: a write that would
  close a cycle (atoms using a molecule) is refused, naming the boards; move the shared part down.
- New board in the chain: `design init <board> --theme-from <tokens-board> --preset none`.
- Before editing a library master: `design users <library> <master>`, say the reach ("2 boards, 9
  cards"), edit with `--shot`, read the using boards' PNGs too.
- Adopting a library on a board that has its own copies: `design init <library> --preset none`,
  `design relink <board> <master…> --to <library> --dry-run`, settle every conflict (rename or make
  equal), run it without `--dry-run`, `design list <board>` clean, then remove the local copies.
  Never keep a local namesake of a library master on the same board: one page holds every master's CSS,
  so shared class names decide each other's look (`design list` names it as a `shared-class` problem).
- A comment on a library part names the library (`ui-kit/nav-bar`): fix it there, never locally.
- A board agent cannot write the library: tell the owner which library board needs the change.

## One theme, many boards

A brand theme (light/dark tokens and the shared CSS) lives on ONE design board, and every other
board takes it: `design theme-source <board> --from <theme-board> --dry-run`, then without
`--dry-run` (or at the start: `design init <board> --theme-from <theme-board>`). It is a property
of the board (frontmatter `theme-from`), drawn as NO card: the taking board has no theme section
and no "how this board works" note (that note lives once, on the theme board); the app names the
source beside the board's title ("Tema: Tokens ↗").
- Change tokens on the source only: `design token <theme-board> key=value --shot` redraws every
  board taking it (`design users <theme-board>` lists them under `themes`).
- A chain is followed: `--from` may name any board taking its themes from the tokens board. A cycle
  (A from B, B from A) is refused, and a trashed or missing source draws the board's own themes
  with a problem.
- An older board still shows a source card and a theme section: re-run `design theme-source <board>
  --from <same>` once; it moves the source into the frontmatter and tidies away the source card,
  the untouched stock note and an emptied title. Own theme cards and anything edited stay.
- `design theme|token` on a board with a source is refused, naming the source. The board's own theme
  cards stay, unused (the dry run names the tokens that differ); remove them once it looks right.
- `design theme-source <board> --clear` takes them back (with no own theme left, the source's are
  copied in first, so nothing changes look).

## Comments on a design board

`comments list <board> --ids` shows each pin with its design line. `design pick <board> <comment>`
names what is under the pin (`lesson-card/done` inside `week-screen`) and crops it. Fix at the
right level: a colour is a token, a shape is the master, one screen's content is that screen. Reply
in text with what you changed; never resolve a comment (the owner does).

## Never

- Never copy a master's HTML into a screen or another master.
- Never make a second master for a theme, a width, a page or a try-out round of one part.
- Never write a design card with `whiteboard update`/`add --html`; never edit the board file.
- Never draw a product screen from kit boxes; a guest on a live link sees the same cards.
