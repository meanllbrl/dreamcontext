# Studio: images and videos the owner reviews

Studio is the Design tab's library of finished pictures and videos. The owner searches it, opens one,
leaves a comment on a region of an image or on a second of a video, and sends the open comments to
you. You fix the source and add a new version. Read this before you add, render, fix or make an
image or a video for a Studio asset. The commands: `studio --help` and the Studio section of
`cli-reference.md`.

This file is the one source of the Studio rules: the core skill, the chat briefing and the media skills
(`image-generation-craft`, `video-remotion`, `video-edit-patterns`, `video-ffmpeg`) only point here.

## When it is Studio's

- The owner asks for a new image or video (in any chat, or with Studio's "Claude'a sor"): you make it
  with his skills and it lands as an asset. A new image: make it (the `uretim-araclari` rules: cost
  first, his yes in chat), then `studio add "<name>" --kind image --import <file> --tags "<what it shows>"`.
  `studio add` files it with its family by itself (a new "Reklam PR13" joins the folder its
  series sits in); `--folder "<folder>"` names one, `studio folder add <slug> "<folder>"` adds one. A new video: Remotion code (the `video-remotion` skill), `studio add … --kind video --repo ~remotion
  --dir <name> --composition <id>`, then `studio render <slug>`. A file you made with another tool:
  `studio version add <slug> <file>`. Never a loose file in the project or `tmp/` as the result.
- The owner names an old one in words: the Pictures block of his prompt, or `media find`, below.
- When it is in Studio, say its name and version and give him the button that opens it:

```dream-actions
[{"label": "Open in Studio", "action": "studio", "id": "<asset slug>"}]
```

  `studio list` prints the slugs. Its newest version shows inline too: `![v3](.studio/<slug>/v3.png)`,
  a video as a link (`[r2](<its render path>)`).

## The asset

- An **asset** is an image or a video: a board with `design-role: asset`. It never shows in the
  Whiteboard list or the Design tree; Studio's Library lists it.
- **Versions are numbered and kept**: an image's `v1.png, v2.png`, a video's renders `r1.mp4, r2.mp4`.
  Never write over a version and never delete one; a fix is always the next number.
- Where they live: an image and an imported video in the project root's `.studio/<slug>/`
  (gitignored); a video made in a Remotion project in that project's `out/studio/<slug>/`.
- Register: `studio add "<name>" --kind image --import <file>`, or for a Remotion video
  `studio add "<name>" --kind video --repo <linked repo|~remotion> --dir <folder> --composition <id>`.
  Then `studio render <slug>` (or `--import <mp4>` for a video that is already rendered).
- Give it `--tags` and a `--description` that say what it shows (a blue terminal, a poster):
  that is how the owner finds it again in a week.
- **Screens are not Studio images**: a page of a product (designed, or a capture of the real app,
  phone or Mac) is a screen in its design and section, never `studio add`: a capture is
  `design master <flow> <screen> --picture <png> [--picture-dark <png>] [--device desktop]` (the
  design skill's `design-board.md`). Studio images are pictures that are not a product screen: ads,
  posters, photos, promo shots.
- `studio add` never leaves an asset loose on Home: no `--folder` and no family folder files it in
  "Images" or "Videos"; name its folder with `--folder "<folder>"`.

## Comments: the review loop

- The owner's comment carries its place: a point or a region box (`x, y, w, h`, in the version's
  pixels), the version it was left on, and for a video the second and the layers on screen.
- `whiteboard comments list <slug> --ids <c…>` prints, per comment, the frame as a PNG and the
  region cut out as its own PNG. **Open both before you change anything**: the comment is about
  what is inside the box.
- Fix the SOURCE (the Remotion code, the layer, the prompt), never paint over a render. Then:
  a video, `studio render <slug>`; an image you made with a tool, `studio version add <slug> <file>
  --from <n> --comment <id,...>`.
- **A new version edits the previous one, never from scratch**: a video's next render is v1's
  Remotion code edited (an AI clip inside it: regenerate only that scene); an image's next version is
  an instructed edit with the version the comment is on and its region crop as references. `--from <n>`
  records "edited from vN" in the version. A from-scratch make only when he asks for a new asset.
- **You close what you fixed**: reply "v3'te çözüldü: <what changed>" (a video `r5'te`), then
  `whiteboard comments resolve <slug> <id>`. He can reopen it.
- **A new version settles only the comments it names** (`--comment`): every other one stays open. One
  where you asked him something (a cost, a choice) stays open until he answers, whatever lands.
  He answered in chat: note it in the thread before you add the version, `whiteboard comments reply
  <slug> <id> "<his answer>" --owner-answered`.
- A comment on an old version: fix it on the newest, and say which version carries the fix.
- `studio comments` lists the open comments on every asset, each with its second, version and region.
  You leave one at a place with `whiteboard comments add <slug> "<text>" --x <n> --y <n> --t <sec>
  --version <n> --region x,y,w,h`.
- The version he looks at: `studio version current <slug> <n>` makes an older one current again.

## Making costs money: you say it, he says yap

- Studio has no generator of its own (owner, 9 Dec). You make an image or a video with his skills
  (`uretim-araclari` and the Studio production skills, `studio skills list`).
- Before any paid step, say in chat what it costs (model, quantity, total). His "yap" / yes in that
  chat, or in the comment thread, is the approval: then make it, no card, no button.
- An image fix is an instructed edit: the region's crop goes along as a reference and the comment
  is the instruction ("change only the marked region"). No masks.
- A key (`FAL_KEY` and the like) is his: it reaches you only through the app's secret card. Never
  read it, print it, or copy it anywhere.

## Layers (videos)

A Remotion project may keep a `timeline.json` beside it: the video's layers (video, text, image,
voice, music, sound effects) with their frames. With `"drives": true` the code reads the file and
Studio may write `hidden`, `muted`, `volume` and `src` of a layer; with `"drives": false` it only
describes the video and Studio writes nothing. When the owner asks for layers and there is no map,
add one that the composition reads (keep the file the single source of those times and files).
Set `"unmappedAudio": true` when a sound in the video is not in the map. Change one field yourself
with `studio layer set <slug> <layer> <hidden|muted|volume|src> <value>`.

## Folders

`studio folder add <slug> "<folder>"` files an asset (an asset can sit in several), `studio folder rm`
takes it out, `studio folder list` prints every folder with its assets.

## Finding an old one

Every version is indexed in the brain's picture store (a video by a strip of four frames). When the
owner refers to a past video or image ("geçen haftaki mavi terminalli video"), the Pictures block
of his prompt names it as `studio:<slug> rN (video)`; otherwise
`media find "<words>" --kind video --since <date>`. Use that address; never guess a file path.

## Skills per kind of work

`studio skills list` names the skills to read before the work: `video-remotion` (writing the
composition), `video-edit-patterns` (pacing, cuts, captions), `video-ffmpeg` (frames, trims,
conversions), `video-watching` (watching a render), `image-generation-craft` (prompts and edits).
The owner adds his own with `studio skills add <name> --for <kind>`; read those too.
