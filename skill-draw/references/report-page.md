# The report page the owner opens

A result, a finding or a plan he reads on the stage or in the side panel. One template, so every
report looks the same whoever wrote it.

1. `dreamcontext report new <topic> --title "<the one claim>"` writes
   `_dream_context/tmp/super/<topic>.html`: every part filled with a sample, a comment on each saying
   what it is for and when to drop it. The page itself is the reference; read it, then fill it.
2. Open it: `dreamcontext super open web <path>` (a normal chat: `dreamcontext present <path>`). The
   app looks at it first, drawn at phone (390) and panel (700) width. `report_not_ready` means nothing
   opened: fix what `fixes` names and open again. `dreamcontext report check <path>` is the same look
   without opening.
3. `--as-is` on the open skips the look, for a page that is right as it stands.

What makes it good, and no check can see: one claim per finding, as its heading; one picture that
shows that claim; plain words in the reader's language; colour only for the proposal or today's
value, and for the problem. File names, codes and tables go in the closed end.

Not a report: a design mockup (`<meta name="dc-page" content="mockup">` in its head, then it opens
as it is), a whiteboard, a drawing inside a chat answer ([chat-html.md](chat-html.md)).
