# Changelog

All notable changes to dreamcontext will be documented in this file.

## [0.50.46] - 2026-12-30

Local build: long texts in Threads stay whole.

- **Everything written into Threads is kept whole:** replies and a run's post are no longer cut at 2000 characters, and a drawing inside them is drawn whole. An older record that was cut says that the rest was not kept.
- **A routine an app sets up keeps its condition.** It still waits for your approval, and the card shows the script.

## [0.50.45] - 2026-12-30

Local build: an insight with several parts shows the right number.

- **A pie or a breakdown that adds up shows its total,** not its first slice: on the phone widget, in `lab list` and `lab show`, and in what agents read at session start. Losses count in the sum.
- **Parts that do not add up are named.** A return, a rate or an average reads "2.6 x · Autumn", or the surface says there is no single number.
- **No new sync is needed.** A goal or objective tied to a named series keeps its number.

## [0.50.44] - 2026-12-30

Local build: a chat keeps your place when its history arrives late.

- **A history that arrives late no longer moves the line you are reading.**
- **A long stretch of steps stays on one line** when the history lands in the middle of it.

## [0.50.43] - 2026-12-29

Local build: a drawing in Threads is seen as a drawing.

- **A drawing in a Threads post or reply is drawn,** on the Mac and on the phone. Anything else in the reply is told in words, never an empty line.

## [0.50.42] - 2026-12-29

Local build: one chat per window, a lighter long chat, and phone files downloaded once.

- **One chat per window.** The rows on the left are the tabs; two chats side by side share one right panel.
- **A chat that waits above its end no longer keeps growing the window's memory.** New rows are drawn when you get near them.
- **A file you see in Threads on the phone is downloaded once.**

## [0.50.41] - 2026-12-29

Local build: a large whiteboard opens at its beginning, at a size you can read.

- **A board too large to show whole is no longer an unreadable strip.** It opens at its start, with its usual text at 10px or more.
- **A view you left is kept,** even a very far one. Boards that already fit, and Studio, open as before.

## [0.50.40] - 2026-12-29

Local build: a timed-jobs scheduler that stopped is noticed and repaired by the app.

## [0.50.39] - 2026-12-29

Local build: the phone chat list no longer holds the Mac's server.

## [0.50.38] - 2026-12-28

Local build: agents can send a zip to Slack and Telegram. (0.50.37 is another local build, not part of this one.)

- **A zip goes where a picture or a PDF goes:** a Slack channel, a Telegram group, a routine's result, a draft card, and as a file in your own Telegram chat.
- **A zip that holds a private file stays on the Mac.** A key or password file, `.git` or a closed brain folder in it stops the send, and the refusal names that file. Only the file names are read; nothing is unpacked.

## [0.50.36] - 2026-12-27

Local build: memory searches on your message, not on the text the app adds to it.

- **The app's own notes are left out of the memory search.** The browser note, server notes and the full-session line no longer steer which files an agent gets.
- **A command line is no longer read as naming a connected project,** so its unrelated files stay out of the chat.
- **When a turn is too long for whole memory entries, their file paths still arrive.**

## [0.50.35] - 2026-12-27

Local build: your members' running work and long voice notes, and a second dashboard no longer doubles timed jobs.

- **A second dashboard runs none of the app's timed jobs.** Timed jobs, wakes, Telegram and Slack bots and clean-up run only in the server the app itself started.
- **Your words under a member's post are taken at once.** The status line shows within seconds, a second message starts beside the first, and a waiting reply survives a restart.
- **A member's running work shows on its Agenda and Stage,** and opens read only on the phone.
- **The team sync only speaks up for a key in a file.** A file two people changed raises nothing; a file with a key in it says it was not shared.
- **A chat opened from History shows the last answer first** and says it is loading; what you write meanwhile stays.
- **A long voice note goes whole in Threads,** and a long message comes folded with Show more on the phone.

## [0.50.34] - 2026-12-26

Local build: the phone stays connected to the Mac, and an agent's post in Threads reaches you.

- **A second dashboard leaves your phone alone.** Only the server the app itself started holds the phone's address.
- **One error line no longer drops the phone.** The Mac asks first and keeps a line that still answers; a dead one is renewed at once.
- **A member's post counts until you see it.** It counts on Threads in any live channel, and an empty channel opens on All when others have unread posts.
- **A post that waits for your answer rings once.** Phone and Mac ring for a priority post, also from a scheduled run, without a second banner when the run ends.
- **An answer to what you wrote in Threads rings your phone,** and a tap opens that post.

## [0.50.33] - 2026-12-26

Local build: the new team sync. It no longer stops or asks you about what two people changed: the other files keep flowing and the next sleep joins the rest.

- **One question no longer stops everything.** A file two people changed in a way code cannot join is set aside, and all the other files still sync.
- **Your version stays with you.** The team's version stays beside it and both are kept until the next sleep joins them.
- **Nothing anyone wrote is dropped.** Two edits of the same section of a task are joined, and a heading that stands twice in a file keeps both sections.
- **A sync cannot hang.** Every step has a time limit, and a sync that was cut off is finished by the next one.

## [0.50.32] - 2026-12-26

Local build: a design an agent shows you opens on the screens that changed, not on the whole board.

- **Only what changed.** The design opens in Studio's own viewer with just the new and changed screens.
- **Before and after.** A changed screen stands beside its earlier version with the changed places outlined. On the phone a Before / After button switches between them.
- **A plain whiteboard is still a whiteboard.** It opens as before, at the place the agent named.
- **A lighter window.** While agents work, the app no longer keeps old copies of the Super's record in memory.

## [0.50.31] - 2026-12-26

Local build: the voice message player starts at the first tap, remembers its place and can be dragged, a Threads channel can belong to an AI Team member, and member photos and chats stay when the server restarts.

- **One tap plays.** Tapping several times no longer loads the sound again.
- **It goes on where you left it.** Leave the chat and come back, and the message is still at your place.
- **Drag to any point.** Pull along the sound wave to move forward or back.
- **A clear failure.** A sound that cannot open says so in one line with a Try again button.
- **A channel can have an owner.** Give a Threads channel to an AI Team member and what you write there without @ is that member's job, answered in the same thread.
- **Members come back by themselves.** AI Team photos show at once, and a member's chat that lost the server returns without you doing anything, with what you had typed.

## [0.50.30] - 2026-12-26

Local build: one Approve covers a teammate's whole Slack job, and your Slack team can start from one permission.

- **One Approve, the whole job.** What the same person adds in that Slack thread goes on without another card. A new job, another person or a guest still asks you.
- **Spending, publishing and deleting still ask.** Inside a job you approved, the known commands for these stop and a card comes. Code an agent writes itself is not seen by this check.
- **One starting permission for your Slack team.** People & permissions has a new row, Everyone in your Slack team. It is off until you turn it on, and a person's own choice comes before it. Nobody's permission changes with the update.

## [0.50.29] - 2026-12-25

Local build: Threads no longer asks you for a yes, and after the app's server crashes your chats go on by themselves.

- **No more Yes / No posts.** The "Needs your yes" label and its two buttons are gone on the phone and the Mac. An old post like that opens as an ordinary post, and you can still write an answer under it.
- **A crash does not lock your chats.** A chat whose turn had ended goes on by itself. One that is still working says why it waits and has a "Close it and continue" button.

## [0.50.28] - 2026-12-25

Local build: a Slack message is no longer lost, a person with permission gets their answer without you being asked again, and one broken chat no longer takes the app down.

- **A Slack message that did not arrive is read back.** While the Mac is awake the channels are checked every two minutes. Every tag gets its 👀 as it arrives, and a message that came late says so.
- **Permission is asked once.** A person you allowed gets the answer and its files. A draft card can now say "always share this" or "never share this".
- **One chat that cannot open closes alone.** It says why in the chat; your other chats and the app keep running.

## [0.50.27] - 2026-12-25

Local build: a job an AI Team member could not start because the project was full is no longer forgotten.

- **A waiting member is woken.** When all 15 of the project's running jobs are taken and one finishes, the member whose job has waited longest is told once, so it can start the job.

## [0.50.26] - 2026-12-25

Local build: an update never puts an older Mac app over a newer one, and an AI Team member is no longer held back by its own job limit.

- **A newer app stays.** Updating, or running the installer again, leaves the desktop app alone when the copy on your Mac is the same version or newer.
- **A broken app is repaired.** If the app is missing the file it starts from, the install command puts it back.
- **An AI Team member has no job limit of its own.** A member starts another job at once; only the project's limit of 15 running jobs stays.

## [0.50.25] - 2026-12-25

Local build: asking an agent to write on Slack in your name no longer needs a set phrase.

- **Ask in your own words.** A direct message to a person goes when you ask for it. A channel post goes in your name when you say you want that, or say yes after the agent tells you it goes from your account.
- **A no still holds.** If you say not to use your name, neither a direct message nor a channel post goes from your account. Nothing goes on somebody else's request.

## [0.50.24] - 2026-12-25

Local build: opening Studio or the first page no longer makes the rest of the app wait.

- **Studio and the knowledge list open without holding everything else.** While they are being read, other parts of the app keep answering.

## [0.50.23] - 2026-12-25

Local build: nothing changes in the app; a new version reaches you sooner after it is approved.

- **Releases are faster.** The checks a version needs now start by themselves when it is installed on the maker's Mac, not when it is published, and a release is tested once on GitHub.

## [0.50.22] - 2026-12-25

Stable release: an App with a see-through logo keeps a readable icon on the iPhone home screen.

- **A light see-through logo can be seen.** An App whose logo is white or light and see-through now gets a dark ground behind it on the iPhone home screen.
- **A cut-out logo keeps its shape.** A logo with large see-through parts is shown whole, with no frame line around it.

## [0.50.21] - 2026-12-25

Local build: an App on a phone installs on the first normal open and its iPhone icon has no black frame.

- **No black frame on the iPhone.** An App added to the iPhone home screen now has an icon that fills its square.
- **"Install" shows up on Android without a hard refresh.** An App that lets the phone keep a copy of its page now sends the new page on the next normal open.

## [0.50.20] - 2026-12-24

Local build: an App opened on an Android phone can be installed from its own page.

- **Install an App on Android from the App itself.** After opening an App on your Android phone, the browser menu no longer says "This app cannot be installed". The App is added with its name and icon.

## [0.50.19] - 2026-12-24

Local build: a replaced Telegram bot no longer makes the new one miss messages.

- **A new Telegram bot no longer misses your messages** when you replace or remove the old one while it is still working on a message. A bot that already got stuck this way before this version does not repair itself.

## [0.50.18] - 2026-12-24

Local build: a Telegram message no longer arrives twice after a restart.

- **A Telegram message already delivered to the Super no longer comes a second time** when the app starts or the Mac wakes.

## [0.50.17] - 2026-12-24

Local build: a waiting question on the phone is answered in its own post, and the Super chat opens whole.

- **A question on the phone's Threads is a plain row.** It opens its post, which says what Yes and No would do, with Yes, No and your own answer above the box. An answer that did not go stays there with its reason and Try again.
- **A reply without a tag goes to the agent you gave the job to**, from the post and from the agent's conversation.
- **The Super chat no longer opens half loaded.** The message box is there from the first moment, and what you send while it loads goes once, with its files.

## [0.50.16] - 2026-12-24

Local build: the phone's Threads in Slack's shape, a phone link that says why it cannot connect, and an idle server that closes quietly.

- **Threads on the phone is laid out like Slack's phone app.** A message that did not go says why and offers Try again, and it is never sent twice.
- **An answered question closes on every screen**, and a routine's older question stays closed.
- **Closing an idle chat's dev server no longer wakes the chat**, and takes nothing else with it.
- **Heavy steps no longer stack when the Mac is short of memory.** macOS's own memory warning, or a booting simulator, lowers how many run at once.
- **Finished work leaves the agenda by itself.** What still misses something stays under "Still open" and says what is left.
- **The tab row on top of Today is no longer cut off** by a long list; in a narrow column it scrolls and says when more tabs wait.
- **A chat the Mac stopped running stays on the phone's list** after a reload, and opens with its own settings when you tap it, also from a notification. A reload never starts one by itself.
- **A job's news is one quiet line**, on the phone and the Mac. Stop from the phone stops the running turn and the background command, and a step a job is carrying out is not asked again.
- **Swiping between projects on the phone no longer slides the whole screen.** The top line, the strip and the tab bar stay where they are.
- **A window open all day holds far less memory.** The live browser no longer keeps every picture it showed, and pictures an agent reads stay out of the chat window.
- **The phone link never stays on "Connecting".** It connects, or says the reason within two minutes. A network that drops UDP is tried again over TCP.
- **The Phone card has "Copy details"**: one line with the version, the state and the last error, with no address, name or folder in it.

## [0.50.15] - 2026-12-24

Local build: the Mac recorder, a phone that opens on a busy Mac, and jobs and questions that no longer get stuck.

- **A voice take on the Mac can be locked, paused, cancelled and sent**, from the composer or the notch. The take is written to disk while you speak, and one left unfinished is offered back once in its own chat.
- **A chat opens on the phone while the Mac is busy.** The phone says the Mac is reachable and the chat is opening. A member's chat that lost its process comes back by itself, and a message just written stays on screen.
- **A job waiting for a heavy step is not closed as idle.** A step left behind wakes a stopped Super.
- **A teammate's question in Slack starts with an eyes reaction and never ends unanswered.**
- **Threads open at once.** A channel, a filter and a thread show right away, and the server reads only what changed. A repeated line no longer takes the whole feed down.
- **The thread panel opens at its newest message and follows it.** Selected words offer Comment and Copy, the @ list is grouped with faces, and the box says who an untagged reply reaches.
- **Marks made by hand go with your next message**, also when the Mac is slow. An app's ignore list with a folder in it works on Windows.

## [0.50.14] - 2026-12-24

Local build: phone notifications and chat rows, more lines in your language, and idle test servers that give memory back.

- **A pressed phone notification opens the live chat**, also with the app closed, never a dead copy of it. The notification shows who it is from.
- **Every chat row on the phone has its last line and time**, also a chat the Mac does not run or reopened. The older-server notice moves the page down instead of covering the header.
- **More Slack, Telegram, hands-free and terminal lines speak the reader's language.**
- **A test server an idle chat left unused is closed when memory is short.** The agent is told once which one.
- **The review gate reads a reviewer's verdict however it is delivered.** A passed job is no longer sent back, and a failed one is no longer missed.
- **Removing a job folder that started always finishes**, also after the app or git was closed half way. The branch is kept.
- **A local install builds the interface again when it is older than its sources.**

## [0.50.13] - 2026-12-24

Local build: the Threads boxes and side menu, and more of the phone in your language.

- **The Threads message and reply boxes grow when you drag their top handle.**
- **The side menu button and Cmd-B work over Threads and the Global team.**
- **The shared board page, widgets and the remaining phone errors follow the phone's language.** Turkish on a Turkish phone, English on any other.
## [0.50.12] - 2026-12-23

Local build: a wider thread panel, and your language on the phone and in Telegram.

- **The thread panel widens.** Drag its left edge; double-click returns it to the usual width, and the width you chose is remembered.
- **Pages your Mac serves to a phone speak the phone's language.** App, sign-in and password pages are Turkish on a Turkish phone and English on any other.
- **Everything the bot sends you is in your language.** Approval, permission, question and notice cards and their buttons in Telegram follow your language rule; the person who asked still reads their own.

## [0.50.11] - 2026-12-23

Stable release: a silent microphone, sharp pictures, channel follow-through and Studio comments.

- **Pictures on the panel are sharp.** `dreamcontext shots` now takes pictures at 2x, so small text no longer blurs on a Retina screen. It also works again with Playwright 1.60.
- **A job asked for in a channel reports back to that channel.** When a Slack channel or Telegram group asked for the work, the finished result is now owed to it as well as to you, until the agent has posted it there.
- **The bot speaks the reader's language.** Its fixed lines in Slack channels and Telegram groups are Turkish for a Turkish message and English otherwise.
- **An update no longer pulls the app out from under itself.** The version you have open stays on disk until you reopen the app, so macOS can still check it when it uses the microphone.
- **Dictation says why it heard nothing.** A refused microphone permission is named, a quiet voice after a slow microphone start is no longer taken for silence, and each such recording leaves one line in the voice log (no audio, no words).
- **In Studio, the comment box opens where you click.** Write several lines, attach or paste pictures, and reply in the same box.
- **A new version settles only the comments it names.** The others stay open instead of reading Done.
- **Threads reads as calm as the Super chat** in the Mac window.
- **A message reaches a job that is still working**, even when the window has no tab for it, also after a hand-over.
- **A release finishes its Mac build by itself.** When GitHub never picks up the Mac job, the release restarts it.

## [0.50.10] - 2026-12-23

Stable release: files in Slack.

- **Files you send in Slack reach the agent.** The agent waits a short time for the attached files and reads them from your Mac, also those posted earlier in the thread. A file that takes longer follows by itself in the same thread.
- **HTML reports open.** An attached web page was reported as "no permission for the file". It now opens like any other file, and a file that cannot be read says the real reason and what to do.
- **Agents can fetch a Slack file by its id** with `dreamcontext super room file`. It uses the agent's own Slack app, never shows a key, and for another person's request opens only the files of that request and its thread.
- **Pictures the agent made can be posted.** A picture, video or PDF from the agent's working folder now goes to a Slack channel or Telegram group, also from a test project inside that folder. Private pages stay closed, and a refusal says which rule applies and what to do instead.
- **Ask your agent to write to another Slack channel.** Name the channel and it posts there with its own Slack app, tags people for real and gives you the link (`dreamcontext super room post`). Only your own request does this. If the app is not in the channel, nothing is sent and the agent says how to add it.
- **No Slack message goes out in your name by accident.** An agent that has its own Slack app can no longer write through your personal Slack connection, unless you ask for it in your own name. Reading and searching stay open.
- **Dictation follows the Mac's microphone.** After a Bluetooth headset connects or goes away, or the Mac wakes, a microphone that opens but delivers nothing is replaced by the current one during the recording, and a headset that never finishes closing no longer blocks the next recording until the app is restarted.
- **PDFs zoom on the Mac.** Pinch, Cmd with + / - / 0, or use the buttons. A PDF opened full window now starts under the title bar, so its top is no longer hidden.
- **Apps open on a Mac without Node.** An App of your project starts with the Node that ships inside dreamcontext when the Mac has none of its own.
- **Threads reads like the Super chat.** Posts use the same text style, pictures of one message open as one group, and sound and video play in place. On the Mac only the Threads row is selected while Threads is open, and the title bar keeps your project's name and page tabs.
- **Change a routine in place.** `dreamcontext automations edit` now takes a new title, job or prompt, schedule and mode, and shows before and after. History and thread stay, so a routine no longer has to be deleted and made again. When an agent changes what a routine does, it still waits for your approval.
- **Routines are set up with more care.** Before an agent creates one, it picks a fitting model, says when a run stops and what it does without asking, and asks whether paid tools may be used.
- **Two designer starts for a new AI Team member.** Variation designer proposes what stays, what changes and the estimated cost before it makes anything. Pre-delivery check looks over a finished image or video before you hand it off.
- **An old npm copy no longer gets in the way (Mac app).** Chats the app opens use the app's own version even when an older `dreamcontext` from npm is installed. The agent tells you when there is one and removes it on your yes, after checking that the app's own command works in a new Terminal.

## [0.50.9] - 2026-12-22

Stable release.

- **OpenRouter models.** Save an OpenRouter key and a chat, a new pane or the sleep can run on a connected model (it runs through Codex, which must be installed). The Super opens one only when you name it; one common word never opens a paid model.
- **Effort for OpenRouter models.** Choose the reasoning effort beside the model; the levels come from OpenRouter, and a model without levels shows no choice.
- **The context ring is right.** It follows the running model's real window instead of assuming 1M, and OpenRouter models get their full window (a 1M model no longer runs at 258k). An unknown size shows used tokens with no percentage.
- **Memory while the brain sleeps.** Chats no longer lose memory on every message for as long as a sleep is running.
- **Slack tags people.** An agent's @Name and mentions now reach Slack as real tags; a name that matches no member tags no one.
- **Large web pages open.** A page over 8 MB opens in the stage, the inline reader and full screen.
- **A quiet phone while you work at the Mac.** When you leave, only what is still open arrives, once; an answer to something you wrote from the phone still goes to the phone.
- **Threads on the phone.** Rows keep their full height, scheduled jobs without an agent sit under the project's own row, and the strip lists channels and "+" instead of projects.
- **Finished jobs stop waiting.** A job with a green browser check no longer queues for a second look at the same code, and a job cannot hold the whole Mac with a hidden full test run.
- **Codex Super in Bypass** no longer asks you to approve its own app tools, and server blocks no longer show in your chat bubble.
- **Plans name what they leave out.** What a new thing lacks beside similar ones is built or told to you.

## [0.50.8] - 2026-12-22

Stable release: 0.50.7 was tagged but never published, so this version carries it too.

- **Reports you can read.** Every agent (Claude, Codex, Gemini) starts a report from one template with `dreamcontext report new`: result and decision first, one picture per finding, technical detail closed at the end. The app looks at a page at phone and panel width before it opens for you; one that is not ready goes back to the agent with what to fix (`--as-is` opens it anyway).
- **Fixed:** a diagram in a tab no longer turns into plain boxes after you leave the tab and come back.
- **Sleep score.** What a sleep writes itself, and a dropped `.bak` backup, no longer count as new brain work.
- **Quieter when idle.** The side menu's unread count refreshes when something changes, not every 15 seconds.
- **No pause on open.** The first time the agents list opens in a project with many tasks, the rest of the app no longer waits for it.

## [0.50.7] - 2026-12-21

Stable release: everything from the 0.50.1-0.50.6 betas except Memory V2, plus the fixes since.

- **Studio.** A flow opens side by side, one comment panel for every screen, and a draft comment is never lost.
- **Phone and Mac in one chat.** Both can write into the same chat at the same time; nothing is shut out.
- **Unread count.** It rises only for what comes back to you.
- **One model table.** Claude, Codex and Gemini pick from one table: the server picks the model, refuses a weak one, and moves off Claude when it nears its limit. Each tool's model list follows that tool.
- **Slack and routines.** Messages keep Slack's format; files and voice reach Slack and Telegram, and when they cannot, the reason is said.
- **Permissions.** A domain allowed "always" is never asked again; a card approves only the words it opened with.
- **Phone.** PDFs pan when zoomed and free their memory; the chat returns to the right conversation, sends smoothly and the keyboard closes cleanly; Codex chats stream live.
- **Steadier app.** A thread no longer jumps on open, the sidebar never cuts the chat, the Super chat survives a restart, a sub-job says "done" once, a routine that reports nothing shows "unclear", Lab Refresh pulls the data, long rules are never dropped silently and GitHub task sync survives long bodies.
- **Leftovers clean themselves.** Every hour, and at once when free disk drops under 20 GB, the app removes finished worktrees, old build output and temp folders; a branch whose work is already home is deleted, and an unmerged one idle 7+ days is saved as a bundle (kept 90 days) before it goes. Its last line is in `super state` and `~/.dreamcontext/logs/auto-clean.log`.
- **Shorter instructions.** Agents read shorter instructions every turn and skills are about 5% shorter, with no rule lost.
- **Beta channel only:** the one-line "Waiting for you" with its Review window, and the one-tap step card for an outward step (Settings › This machine › Beta).
- **Off for now:** Memory V2 (no move offered off Beta; a project already on V2 stays on V2) and bilingual search keywords (`DREAMCONTEXT_RECALL_KEYWORDS=on`).

## [0.50.0] - 2026-12-01

- **A finished job stops waiting.** Once a job has its green browser proof, one more look at the same code only runs when the Mac is free; it no longer waits in line. A review that passed is not reopened for small remarks.
- **No hidden full test runs.** On a job's branch, a script that turns out to run every test (an empty file list included) is stopped the moment the test runner starts, so one job can no longer hold the whole Mac's line.
- **Refresh pulls the data too.** An insight can name its data-pull script (`pull: pull/refresh.mjs`); Refresh, Sync board and `lab sync` run it first, then read the fresh copy. If the pull fails, the card says so and keeps the last good numbers with their date, never showing old data as new. The script must live inside the brain: symlinks and paths outside it are refused.
- **The board's "who does it" menu.** The AI Team is one row; pressing it opens the members in the same menu, with a way back and arrow keys. Under a member's name is its role, never the start of its instructions. A project with no member keeps the row, which leads to adding one.
- **Telegram, like a person would use it.** A picture reaches the chat once: a retry, a second path or a restart never sends it again; asked for again later, one quiet line points at it. A question is one message under its pictures (one album), with the line that explains it inside; it never moves down, it is pinned while it waits and the pin goes once he answers. A job's status is one message, pinned while it runs, and a short update about it changes that message instead of a new one; after a restart the same message is edited. A short result with its pictures is one album, the result its caption.
- **A slow, busy Mac.** At most 2 type-checks, test runs or browser checks run at once across the whole Mac, short ones included, and only 1 while it is hot or heavily loaded.
- **No second session after a restart.** A job that was mid-way when the app restarted gets 10 minutes to come back before it is called gone, so it is no longer handed out a second time. A chat is started without a window only once the window has really been closed for 45 seconds.
- **Fast design jobs.** A one-screen look or copy change can run in a fast lane: one short code read and one screenshot. Anything that touches money, sign-in, analytics or data always takes the full check, and "tam doğrula" turns any fast job into a full one.
- **Waiting on CI.** `dreamcontext ci wait` waits on every run of one commit and stops before the shell's time limit, in place of `gh run watch`.
- **One sidebar on the Mac.** The left sidebar lists every project on every page: on Chat it shows each project's chats, on Whiteboards each project's boards, elsewhere the projects themselves. Clicking another project's row or board opens it in one click, and the window shows it only once it is ready, so nothing flickers. The sidebar is a little wider by default (232 px instead of 200) and can still be resized.
- **Page tabs.** The page icon strip is gone on the Mac: Chat, Tasks, Insights, Whiteboards and Apps are tabs in the title bar, everything else is under More. The project name in the title bar opens the project picker. The phone and tablet layouts are unchanged.
- **Where you were.** Back and forward, the palette and the picker work across projects, and each project reopens on the page and item you left.
- **Smooth app.** Typing in the message box no longer redraws the chat area around it. Changing project keeps the project you leave on screen until the next one is drawn, so no empty card flashes. Boards show an outline while they load instead of a "Loading" line.
- **Super children use fewer tokens.** A session the Super started hands off to a fresh one at 250k instead of 300k, and new work sent to a child already past that point asks it to hand off first, so the work does not ride a huge old context. Your own chats keep their limits.
- **Nothing you send during a handoff is lost.** A message written while a session is handing off waits and arrives once, in the fresh session, after it has read its handoff.
- **The right model for the job.** The Super's model table has one row per kind of work, and a sub-agent opened without a model under a Fable session runs on Opus instead of Fable.
- **Does the Super raise token use?** Stats › dreamcontext answers it: the same kind of work with and without the Super, the Super's own share included, cache reads shown apart.

## [0.41.23] - 2026-11-19

Beta on 0.41.22: everything in 0.41.22, plus new surfaces not yet tried by many people. Local build; not published.

- **Global members.** A global member's header names its project first, and global members appear in every project's Team list.
- **Run from the phone.** A child session's run card can be run from Telegram with ▶ Çalıştır.
- **Telegram groups.** Your bot answers in a group you allowed when someone tags it; every change it would make is sent to you privately first.
- **Member writes to the Super.** An AI Team member can write to the Super on its own, without being asked.
- **Board Sync.** A Sync button on the board syncs it with the team in one press; on a conflict the drawings are merged item by item, so nobody's drawing is lost.
- **Voice message card.** A voice block in the chat shows as a playable voice-message card.
- **Test counts.** A test run no longer counts log lines printed by test fixtures as failures; only real failures are counted.

## [0.41.22] - 2026-11-19

Patch on 0.41.21. Local build; not published.

- **Telegram.** A Super that is asleep or whose window is closed now wakes when you write to it from Telegram.
- **Telegram voice summary.** When you ask for a voice summary and the answer has no audio, a clear line now appears instead of silence.
- **Memory.** The memory hint on each message now finds the running Mac app's recall server, so it answers faster.
- **Agenda.** Every day in the agenda strip and both arrows can be clicked, including days still ahead.
- **Publish approval.** The approval card folds the waived findings under one toggle, so the card stays short.
- **Sidebar.** A project row keeps only its menu and the plus button; the eye and the arrow now live in the menu.
- **Page viewer.** The bar now sits in a band under the page instead of covering it.
- **Chat buttons.** Pressing several answer buttons adds numbered lines to the message box instead of gluing the text together.
- **Floating cards.** A wide floating card slides its title out of the way of the hover lights, a narrow one fades it; both respect reduced motion.
- **Agent photo.** A global agent can now have a profile photo. It shows in every project: team rows, the member card, the feed, the inbox and its Telegram bot.
- **Tasks.** A task page can copy its slug and delete the task, with a clear confirmation.
- **App approvals.** A waiting app install, publish, update or logo opens by itself as a pop-up with the same Approve and Reject buttons. Closing it decides nothing.
- **Publish approval.** Lines the owner's own words trigger no longer stop a publish request: they are grouped by word on the card and one Approve passes exactly those.
- **Telegram cards.** A question card buried under later messages comes back to the bottom of the chat. `super ask` no longer says it reached you when Telegram did not carry it while you are away.
- **Telegram files.** The same card file reaches the chat once per turn, not twice.
- **Super questions.** A line above the message box leads to an open question that scrolled out of view. A question shows only the cards it names.
- **Telegram answers.** A Super answer repeated after its question card is not sent a second time, and option pictures now reach the phone.
- **Push notices.** A push into a throwaway repo the same command created is no longer reported as sent.
- **Narrow window.** A shown card folds to a tab over the chat when the stage is narrow.
- **Clone.** A project clone may take up to 30 minutes instead of 10.
- **Moved folder.** A moved project folder asks "Are you sure?" instead of showing a warning.
- **Automations.** An automation's fire prompt no longer runs a judged memory recall.
- **Agenda.** Pressing a line filters the Super chat to that line's conversation, and a search on the agenda card finds every day.
- **Whiteboard security.** A board's quick edit now runs in an empty folder, so it can read only the pages its allow rules name.
- **Member routines.** A routine made for an AI Team member runs as that member, instead of creating a second member for each routine.
- **Fewer questions.** Agents ask far fewer question cards: a clear choice is taken and said in one line, work you asked for or approved starts without a start card, and a card comes only when the work is truly blocked.
- **Super on Telegram.** An answer written in another language than yours never reaches your phone; a short note the Super writes between steps waits and goes only if it was its last word; a voice, picture, card or answer that did not reach you is told to the Super.
- **Telegram questions.** Question pictures reach the phone, each option is said once, and no extra line follows the card.
- **Nightly routines.** A nightly routine no longer sends a false "not approved" notice.
- **AI Team.** A member never runs in Ask mode; an old stored Ask runs and shows as Balanced. A member's own question comes as the chat's own question card, calmer and fitting a narrow screen. A member's helper session no longer comes back as a chat tab after a reload.
- **Super stage.** The question bar and a presentation's tab row no longer overlap; a presented or side-by-side card keeps To Others and full screen.
- **Agenda card.** One header row (Agenda, search, list/board) that keeps every button at every size.
- **Permissions.** No empty Allow card for a request the child already moved past.
- **Memory.** A connected project's memory is read only when your message names it, and a sub-agent's message is never remembered as your words.
- **Whiteboard export.** An exported picture looks exactly like the board on screen, split for the phone.

## [0.41.19] - 2026-11-12

Patch on 0.41.18, local build; not published.

- **Whiteboard.** Pinching in close on pictures in dark mode no longer freezes the board (WebKit).
- **Telegram.** A report page sent as a PDF now carries its pictures.
- **Super.** `super delegate --outward`: a push, PR or deploy the owner's own message named is done by the child.

## [0.41.18] - 2026-11-12

Patch on 0.41.17, the candidate for the public release: everything finished after the 0.41.17 cut, built together. Local build; not published.

- **Whiteboard.** Quick edit: Claude draws on the board directly, Ask the Super stays beside it, and an empty region can be chosen to draw in.
- **Children and MCP.** A child that asks for an installed MCP server gets it at the end of its turn and keeps its session; the Super picks up a newly connected MCP without a restart.
- **Chat.** The project row's + opens a new Claude window at once, no menu; a report page with a diagram no longer jumps while you scroll.
- **Plan.** Every question card a Plan chat asks carries the plan summary (Plan mode 2.0).
- **Apps sharing.** A late approval still shares; a large file warns instead of stopping; `apps publish --fresh`.
- **Tasks.** Closing a parent to completed or cancelled closes its open sub-tasks with it ("closed with its parent").

## [0.41.17] - 2026-11-12

Patch on 0.41.16: the overnight audit fixes (general and Apps) and the agenda fix, built together. Local build; not published.

- **Apps.** A shared app that needs npm starts from the Dock too; a crashed app restarts from its tile; refusals say why and what to do; the template shares nothing until the agent decides; the main Super and an app's own member run changing app tools only on the owner's word; plainer Apps page and CLI answers.
- **Speed.** The prompt hook with the app open goes from about 2.5 s to 0.9 s (p50) and `memory recall` from 2.5 s to 0.7 s; the recall cache shrinks from 47 MB to 15 MB; Settings → Recall no longer freezes the server; unchanged lists answer 304; a Stop never waits on a slow type-check; a new chat tab is named from the first message with no extra turn.
- **Tokens and memory.** The pattern gate fires on 3.9% of prompts instead of 91.6%; the hook searches only the owner's words and prints its long blocks once per session; the snapshot spends its room on tasks; sub-agents get a briefing fit for their type; skill and agent descriptions are one sentence plus triggers.
- **Sleep.** Specialists read one sleep packet; quick fixes from the audit; recent decisions are no longer archived to hit a soft size target; old PRD changelog entries can be compacted (`features compact`).
- **Tasks, Plan and Develop.** One task-filing standard, worded the same in every skill and briefing: a task only for big work, ONE per job with its steps and waves inside, a sub-task only for a part delivered and checked on its own; only "a Super child never files" is enforced, with no numeric cap (no daily limit, no sub-task refusal); Develop has a no-task path and reviews the code before one build and one look; Plan lints its wave map (Plan mode 1.9, Develop 1.8); builder heavy counts repeats per code tree, prints base reds apart and does not count a broken harness.
- **Doctor.** Warns when Node is below 22.16; reports the task-sync queue; a snapshot past its target is `info`.
- **Agenda.** It keeps its size when you leave the stage and come back.

## [0.41.16] - 2026-11-11

Patch on 0.41.15: two small fixes. Local build; not published.

- **A Codex or Antigravity chat that fails now says so.** When a turn cannot run (for example Codex has no quota left), the chat shows that tool's own message, naming the tool, instead of staying silent.
- **The data-share check script no longer reports a false "reset".** It reused a stale connection; the route itself was fine. Only the verify scripts changed.

## [0.41.15] - 2026-11-11

Patch on 0.41.14: thirteen finished jobs built together. Local build; not published.

- **Packs, Announcements and Taxonomy pages are gone.** The council, multi-review, goal-skill and video-watching skills are built in, no install step. The What's New page and the tag vocabulary page are removed.
- **An AI Team member's question and permission reach the owner.** A member's team card says "asks you" while it waits and shows its current job. An owner's Allow holds what he saw, lasts as long as its job, and works in a child's worktree. The permission screens read clean.
- **A child's owner card is done where the owner is.** A run, secret or checklist card is done from his bar or the Super chat, in the child's own folder; the result reaches the child even after a pause or a restart. Telegram says it is a Mac step and offers a reminder.
- **An app's own agent runs its app's changing tools.** After the owner approves a row, the app hands it to its own agent; the main Super passes only in a turn the owner opened. Every refusal names the owner's step.
- **Team-shared app data.** An app's hand-made data is shared across one brain's teammates, with gates, a pause during a team pull, and an owner notice.
- **Telegram questions read right.** Only a tap or a reply to the card closes a question; only routine and member results fold. Pictures from an app's data, task assets or a child's worktree reach the phone, and one that cannot go says why. A question with drawings arrives as separate photos "A · label", each drawn whole at a phone's width.
- **A board has a writing field for the Super Agent.** At the bottom of a ready board; the selection rides along. The Boards toggle takes its clicks again.
- **The Tasks page opens faster.** It reads a light task list; a task's page reads its own full text.
- **A running session is named by the model it reports**, not a stale table row.
- **The file-chooser guard in the desktop web view really installs**, which stops the photo-picker crash.
- **A second Claude account no longer locks** on a real projects folder.

## [0.41.14] - 2026-11-10

Patch on 0.41.13: two finished jobs built together. Local build; not published.

- **An automation opens from the AI Team routine card.** The edit window, with the "Sonuçlar Telegram'a da gelsin" tick, opens from the routine card. The separate members list on the Automations page is gone. Deleting an automation that has only one member now answers 409 instead of leaving an empty shell.
- **An MCP server that needs a sign-in says so.** Its card shows "sign-in needed" with a Settings button. The Super and the child it delegates to both know which servers still need a sign-in, and the orchestration guide says so.

## [0.41.13] - 2026-11-09

Patch on 0.41.12: seven finished jobs built together. Local build; not published.

- **Telegram bots keep their menu up to date.** Every start brings a bound bot's profile and command menu up to date, the Super's bot included.
- **A member's bot has /dur and /durum.** The two commands stop or show only that member's own work.
- **A page with its own light colours stays readable in dark mode.** It keeps its light canvas in both themes.
- **Telegram speaks your language.** Every turn the server writes carries the line that tells the agent which language you use.
- **The Super's own notes stay off Telegram.** A note-only event, such as its own permission notes, is no longer sent to your phone.
- **A long command is no longer refused for its length.** The Super decides a child's permission on the whole command; a plain delete of scratch files in the temp folder needs no card.
- **The Super has its own schedule.** Tell it "every day at 9, do this": `super schedule add|list|change|cancel`, with the answer on Telegram, on the Mac, or wherever you are. An automation's results, failures and questions can also come to Telegram through the Super's bot ("Sonuçlar Telegram'a da gelsin").

## [0.41.12] - 2026-11-09

Patch on 0.41.11: seven finished jobs built together. Local build; not published.

- **Every Super question reaches Telegram while you are away.** Each open question arrives as its own clean message, a refused send waits and goes again when you turn away, "reached" now says what really landed, drawings come as pictures, and an answered card turns "✓ Cevaplandı".
- **A member's job writes temp folders without a card.** An AI Team member and its child jobs do ordinary work such as writing to the temp folder with no permission card; secrets and code-running files keep theirs.
- **An agent's app request asks you first.** When an agent wants to publish, install, update or change the logo of an app, you get an Onayla / Reddet card on the Mac, on Telegram while you are away, and a band for a version that is not published yet. Onayla lets it run that plan once.
- **Fewer tasks.** A task is only for big work; waves live inside it, sub-tasks open only when you ask, and a review loop needs no task.
- **Telegram'a bağla in a member's menu.** The member's ⋯ menu binds a bot to that member in one step.
- **A member's bot carries the member.** A bound bot gets the member's full name, a short description and its photo at the first start; a slow name or photo never holds up the bind.
- **A new window has a name.** A window opened from the left menu is called Window (Pencere), then Window 2, instead of Chat.

## [0.41.9] - 2026-11-09

Patch on 0.41.8: six finished jobs built together. Local build; not published.

- **A quieter left menu.** Each row in a project shows one mark: a spinner while it works, a red count when it needs you, a plain count for unread. A small + on hover opens a new window. The old rings and badges are gone.
- **Telegram questions explain themselves.** A question from the Super that arrives on Telegram shows its description and a note under each option, and a failed send is never sent twice.
- **"Mac'e döndün" from any chat.** With Telegram's automatic part on, writing in any chat of any project on the Mac ends it, and so does answering a card or clicking Allow or Deny on a permission card. A run you started by hand is never ended this way.
- **The tmp folder cleans itself daily.** Every project's `_dream_context/tmp` drops files older than 14 days once a day. A file something still links to is never deleted.
- **Telegram asks you only when you are away.** The Super's questions and its children's permission requests reach Telegram only while you are away from the Mac; at the Mac the Mac card is the only one, and they are sent once you turn away.
- **No false "göndermeden bitti" on Telegram.** A Super turn that already spoke never gets that line, and its messages arrive in the order it wrote them.

## [0.41.8] - 2026-11-09

Patch on 0.41.7: five finished jobs built together, plus one change. Local build; not published.

- **Telegram follows you.** While you are writing to the Super from Telegram, everything it writes you goes there, and a job's result reaches the phone even when it finishes under a message you typed at the Mac. The bubble you send from Telegram is a normal message with a Telegram label, and one message is answered once.
- **The Mac stays awake while you are on Telegram, by itself.** Your first message from the phone starts the "Yalnız Telegram" mode (lid closed, no link). It ends only when you write to the Super at the Mac, with one line, "Mac'e döndün". Touching the keyboard or mouse, or writing in the Telegram app on the Mac, does not end it. A run you started with the button or the link is never ended this way.
- **No "bitti" line after every answer.** The Super's answer on Telegram is not followed by a "1 iş bitti" line.
- **The admin bot connects after Start.** Press Start on the admin bot in Settings and it links itself.
- **The CLI opens faster.** Every command starts about 0.3 seconds lighter and prints exactly the same.
- **A folded Team row shows no member rows.** Only its summed ring and count show, and the open member's row is the folded row itself.

## [0.41.7] - 2026-11-08

Patch on 0.41.6: twelve finished jobs built together. Local build; not published.

- **Every AI Team member and the Super Agent can have a Telegram bot of their own.** A bind sheet, a Settings manager bot and one-tap bot creation pair a bot with a member. The bot talks to that member's thread, the Super's questions can be answered from its bot, a routine's result arrives through the member's bot, and photos, voice notes and files go through. Run and secret cards show on the phone and in Telegram, and `/dur`, `/durum` and `/gundem` stop, report and list. Hands-free can be driven from Telegram too, and works with the app closed. The old per-routine Telegram channel is retired.
- **Plan understands first.** Before it drafts, Plan asks two to four questions about the real problem and may push back. A change you will see gets a UX flow in your words and a drawing, and nothing is built before you say yes.
- **Eco mode is one setting for this Mac, on by default.** The Super's children hear the hand-off note on time, also during a long turn of shell and agent calls, and hand off into their own task, never someone else's.
- **A change you did not make never stops a member.** A member keeps working on the last text you approved while a change waits for you, the banner names the change, and a new member that takes an earlier member's name starts clean.
- **A job the app restart cut off continues by itself.** The Super's child that was mid-job when the app restarted resumes, and is never shown as done by mistake.
- **What the Super shows reaches your eyes.** Answer chips read their whole title, and a presentation that was skipped or is not on your screen is never called shown.
- **Stage cards show only lights that work.** An inert grey minimise light is not drawn; floating cards and group tiles show red and green only.
- **The Team row in the drawer stays quiet when open.** Its summed ring and count are drawn only while it is folded.
- **Publishing an app keeps its native source.** A file the app compiles is no longer dropped, and a file that stays is never read into the package.
- **Test runs are counted once per folder.** A suite is keyed on the folder it runs in, only a provably whole suite keeps a record, and a long run can be started detached and waited for.

## [0.41.6] - 2026-11-08

Patch on 0.41.5: seventeen finished jobs built together. Local build; not published.

- **Planning and Develop work in loops that settle.** A plan keeps a ledger of what the reviewers found, stops when the same kind of finding survives a revision, and shows you one stop card. Every way into Develop passes the same plan gate. Waves that do not depend on each other start together, and each review round runs through one command.
- **A Super answer carries its cards.** The cards a turn put on the stage sit under the answer as small chips, and one click brings a card back, even one you closed. A run's document opens in the side file panel instead of a "Full report" link.
- **Stage cards behave like Mac windows.** Red closes, yellow minimizes, green goes full screen, and the ask button is clearer.
- **A question card that points at something it does not show goes back to the agent.** A card that says "like in the example" and carries no example never reaches you.
- **The Super answers in your language.** Only your own words decide it, and every turn names it. A send that waits behind a question card says it has not been read yet.
- **A finished job is not "done" too early.** A job whose background work ends later is shown done only after the turn its notification owes. A local slash command's result no longer reads as a turn end.
- **The Super stage does not lose the Super.** A second bridge for the pin no longer silences the first, and a finished answer no longer has a hover "steps" link over the "To your message" line.
- **The Super picks the model per job.** The cheapest model that fits, haiku only for read-only research, sonnet or opus for anything that writes.
- **One draw skill.** Excalidraw and whiteboards become a single built-in draw skill, installed with every setup, and agents load it at the right moment. Older copies are migrated safely.
- **Routines start within a minute of their slot.** No card calls today's owed run "tomorrow", a member's routine runs show on its page (live while running, the result after), and the scheduler interval changed: the app shows "Refresh scheduler" once after the update.
- **The mic is always there.** The mic and spoken replies are one split button with a setup menu.
- **An answer card ends at its padding.** No empty gap under its last line.
- **The Working pill keeps its place for the whole turn,** so the chat stops jumping at every step.
- **The Apps page uses the full window width.** "Install from a link" sits at the right edge.
- **Your own Share click is never refused.** On your Apps page, Share is no longer rejected as "not the owner".
- **Safer owner key.** The app asks for it only from frames on its own port.
- **Builder fixes.** A review round's paths are checked against git, a harm that was written is always found, and a verify script goes through the heavy-step line however it is spelled.

## [0.41.5] - 2026-11-08

Patch on 0.41.4: one batch of fixes and small features, built together. Local build; not published.

- **The Super stage keeps its width.** With many live cards open, the middle chat no longer narrows, and the cards you placed yourself stay where you put them.
- **A picture card is only as wide as its picture.** Extra width goes back to the chat.
- **A picture chip shows its picture on hover.**
- **Super card buttons are clearer.** A small "minimize", an X menu that can close a card together with its own card, and no "add" in the Super header.
- **A team member's click never shows a blank page.**
- **Approval only for what comes from outside.** Whatever you do on this Mac (a member, a routine, writing instructions) is approved at once, with no card.
- **A simpler composer.** The branch chip sits beside the plus, and while it works there is one send button.
- **Routines run on time.** The scheduler no longer stalls under background throttling, and one project no longer holds another's routine back.
- **A board presents, it does not limit.** A member with a home board runs by its autonomy level; limiting it to the board is now an opt-in.
- **Agents know the tools of your apps.** Every agent sees the tools of the apps installed on this Mac and takes the answer from the app itself.
- **The Super's agenda stays on your Mac.** It no longer leaks to a teammate's computer, and sleep and session files are not synced by email.
- **A job's servers close when the job ends.**
- **The Super never claims a summary it did not write.** Everything it wants you to see is in its visible text, and there is no thinking box in the Super chat.
- **The same code is not tested twice.** A passed check leaves a receipt tied to the code.

## [0.41.4] - 2026-11-07

Patch on 0.41.3: the Super keeps every topic, the Super chat stops jumping, and Apps becomes a store. Local build; not published.

- **The Super does not drop a topic.** While you still have a question open, its answers are not held back, and a topic it missed twice shows up on the agenda as "Cevaplanmadı" with a "Gerek yok" button.
- **No separate "Working" line in the Super chat.** The chat no longer jumps a row between steps; the elapsed time now sits at the end of the quiet steps line.
- **Apps looks like a store.** "My apps" and "Shared Apps" tabs, shelves led by icons, and a product page that reads the app's README.
- **Share hands the work to Claude.** No form: one click opens a one-time permission, Claude cleans the files, writes the README and publishes. An app goes public only when you click "Herkese açık paylaş", and that asks once.

## [0.41.3] - 2026-11-06

Patch on 0.41.2: routines, a quieter Super, and approvals where you are. Local build; not published.

- **"+ New routine" on a member's card.** It hands the job to that member's Super to set up; the plain form opens only if the Super cannot take it.
- **Routines catch up.** A routine that was missed while the Mac slept can be set to run once when it wakes, and the schedule remembers when it last ran.
- **A Super turn stays quiet.** While it works, its steps show as one calm line. When the answer lands the line goes away, and a faint "adımlar" link under the answer opens them again.
- **A member's Instructions card reads whole.** One column, the opening line first, and if it is slow to load it says so and offers a retry.
- **A plainer permission card in Bypass.** It says in one line why it asks and folds the command away. Allow and Deny work from the phone, and agents write long scripts to a file instead of pasting them.
- **AI Team approvals on the Super screen.** When a team member waits for your yes, the question shows up on the Super screen, not somewhere else.

## [0.41.2] - 2026-11-05

Patch on 0.41.1: the Super screen gets calmer and the Team list gets truthful. Local build; not published.

- **Team rows look like the people they are.** Each member shows their real photo or face, a star marks the one that is the Super Agent, and nothing pretends to be loading when you open the list.
- **A quieter Super head.** The line telling you that you talk only to the Super Agent is gone. New session and Turn off sit in a small ⋯ menu, and the left menu has a "+ New window".
- **Routines are clickable.** On a member's card on the Super stage, click a routine row to open it.

## [0.41.1] - 2026-11-05

Patch on 0.41.0: shared apps. An app you built can now go to other people, and an app someone shared can come to you. Local build; not published.

- **Share an app privately or by public link.** On the Apps page, pick who may open it (named GitHub accounts) or make a public link anyone can use. Only the app itself goes out, never your data or your keys.
- **Install with a clear warning.** Opening a shared app link shows what the app is, who made it and what it will be able to do before anything is installed. It installs with its own settings and its own keys, empty.
- **Update, or keep your own copy.** When the maker publishes a new version you choose: update, or make your own copy that stays as it is and is yours to change.
- **Remove and restore.** Removing a shared app moves it to the trash; restore brings it back. If the packages fail to install after an update, you are told, and Undo puts the old ones back.

## [0.41.0] - 2026-11-04

First public release since 0.40.0. It carries every local cut from 0.40.1 to 0.40.7 below: every AI Team member is a Super Agent of its own, with a Team row in the drawer; the Super Agent answers a Bypass child's permissions and its record stays on your Mac; account usage that is right and fast; Codex can ask you a question and Gemini (Antigravity, beta) tool rows are honest; board groups reorder by drag; the design skill comes with every project and the engineering skill is folded into the agents.

## [0.40.7] - 2026-11-04

Patch on 0.40.6: four approved branches in one local build. Nothing limits how many references you can attach to a Super message, board groups reorder by drag, the design skill ships with every project, and the engineering skill is folded into the agents that build and review code. Local build; not published.

- **No limit on references in a Super message.** The "at most 5 references" notice is gone: attach as many files, tasks and notes as you need (a hidden safety ceiling of 100 only guards against a broken message).
- **Board groups can be reordered.** Drag a group header in the Whiteboards list to a new place, or use the group's ⋯ menu (Move up, Move down). The order is kept with the brain, so another machine sees it too.
- **The design skill comes with dreamcontext.** It is installed in every project and every AI tool, no longer an optional pack, and `/apps` loads it. A design file you edited is kept on `dreamcontext update`, never overwritten, and named in the update notes.
- **The engineering skill is retired.** Its rules now live inside the agents that build and review code, so nothing needs installing. `dreamcontext update` removes an installed copy that you never changed and keeps one you edited, telling you which.

## [0.40.6] - 2026-11-04

Patch on 0.40.5. Local build; not published.

- **The open AI Team member is the selected row in the left menu.** Open a member and its own row lights up, not the Team row above it, so you always see who you are looking at.
- **Every AI Team member's stage keeps its own agenda card.** Each member shows its own agenda on its stage, and the card is never retired to make room for another.

## [0.40.5] - 2026-11-04

Patch on 0.40.4: every approved branch of the last days in one local build. Account usage that is right and fast, a Super chat that uses wide screens, parked chats that stay visible, a calmer Team row and a Codex that can ask you a question, and tool cards that tell the truth on Codex and Gemini. Local build; not published.

- **Account usage is right and quick.** Each account reads its own numbers (a folder signed in as someone else says whose it is and shows none), Refresh re-reads every account at once in seconds with "Reading usage…" per row, and the panel refreshes itself while open. The plan badge is the account's own, so the $200 plan reads Claude Ultra, and an account with no 5-hour limit draws no 5-hour row. A full bar reads "full · back in X" and the refusal names the window.
- **"Keep for my chats only"** replaces the old label, with what it does always visible beside it. If every account is kept that way, the list warns you and one click opens the top account to routines. A routine that waits for this says so in plain words.
- **A parked chat stays visible.** It looks like any chat with the composer open, and your first message wakes it and is answered once, with no divider.
- **The Super chat takes the room on wide screens.** The agenda is no longer mirrored on an empty side, so on a 1800 px window the chat grows from 730 to 848 px.
- **The Team row lines up with Chat.** A project with no members reads "Set your team" on the same left edge as "Chat", and members hang one level under the Team row, smaller and lighter.
- **Report pages draw their graphs and tabs on the Super stage.** A dc-graph shows its arrows and dc-tabs switch, in the card and in fullscreen.
- **Report rules.** A product mockup in a plan report wears the product's real look, and a sequence of more than four steps is a graph, not a row of chips.
- **A Codex chat can ask you a question** and gets your pick back. Before, the card closed itself and Codex said "sent" into nothing.
- **A card the chat skipped is told to the agent.** When Codex or Gemini writes a run card the chat has to drop (a command on two lines), the agent now hears what was skipped and why, once, after a clean finish, and fixes it. Never after you pressed Stop, switched account or typed over it.
- **Gemini (Antigravity) tool rows are honest.** A failed command reads "Couldn't run a command" with the command, not "Tried to ran command". A sub-agent's shell runs in your project, not in a skills folder. A file read that another step's refusal marked as failed says "result unknown" instead of showing the wrong path.
- **A sharper design skill:** hierarchy, spacing and colour budgets, states and truth, a new product UI page, and phone layout traps.

## [0.40.4] - 2026-11-03

Patch on 0.40.3: the Super Agent's record stays on your Mac, a calmer left drawer and a flatter image viewer. Local build; not published.

- **Your Super Agent stays on your Mac.** A project set up by an older version could commit the Super Agent's record to git, so someone who cloned the repo saw your last question. `dreamcontext update` now adds the missing lines to the brain's `.gitignore`, takes any Super file git still tracks out of its index (the file stays on your disk; commit that removal), and a Super record written on another Mac or in another folder is no longer opened.
- **Search your projects** from the Projects header in the left drawer.
- **The drawer opens at its narrowest width** by default, and a collapsed project hides its Team row too.
- **Every project has its Team row,** also with no members yet: an empty one lets you make the first member.
- **The image viewer has one solid bar under the picture.** Its buttons no longer cover the image or each other, the name gives way first on a narrow window, only keyboard focus keeps the bar up (a tap wakes it), and the images of a task step through the viewer one by one.

## [0.40.3] - 2026-11-03

Patch on 0.40.2: the Team row in the drawer, a Gemini reply fix and a report-page fix. Local build; not published.

- **The Team row opens in place** under a project, after the chats and New chat, and stays usable with 20 or more members: each member scrolls in its own box, and a member's answer to you is a notification again.
- **A member's own stage shows its own cards:** Rutinler, Talimatlar and an Üye card that names the member. Its saved card layout comes back, and your gestures on an off member's stage work, so its Üye card opens.
- **Delete a member in one step.** It removes the member with its routines, all or nothing, keeps a trash copy outside git, and the member leaves the Team list at once. A routine's delete no longer fails with a 404 while its row is open.
- **A request to a Super Agent shows once in the flow, and its answer once.** After a restart, a turn that closed main's request is still counted as main's work.
- **A Gemini (Antigravity) reply no longer cuts off or hangs.** The first-word limit never closes a turn that is still starting; a turn the agent never starts answering stops after 90 seconds and says why; a tool server is checked with the agent's own handshake.
- **A report page no longer squeezes a list of label and text rows** into one letter per line.

## [0.40.2] - 2026-11-02

Patch on 0.40.0. It carries 0.40.1, which was cut locally and never published, plus AI Team Waves 1 to 3, the Super Agent's permission fix, app data and several fixes. Local build; not published.

- **The app no longer freezes for minutes** on a Mac whose temp folder holds many old test folders: measuring leftovers is now fast.
- **Every AI Team member is a Super Agent of its own.** Each member opens on its own stage; one Ekip row per project and a Global ekip row; a New chat menu and Üyeleri yönet. The main Super's request lands in the member's own Super, and the phone can open a member's live Super, write to it and answer its question.
- **App data lives in the brain**, stays on this Mac, never syncs, and is backed up outside every repo. An app's own assistant writes only in its own data folder and reads no other app's data; a bound AI Team member is not held to that.
- **A project's right-click menu can remove it from the app** after asking; the folder stays.
- **A setup chip beside the sleep score shows only real problems.** Codex and Antigravity are optional tools, listed gray and neutral.
- **A chat picked in History opens in its own window** and the chat area comes forward.
- **Every picture on a report card opens again** after the viewer closes.
- **The Super Agent answers the permissions of a child you run in Bypass.** A permission such a child still asks goes to its Super first, which allows or denies it; one it cannot decide, or does not decide in time, comes to you on the screen and on your phone with Allow and Deny. A permission that is no longer asked leaves no card behind.
- **Switching project keeps the page you are on.** On Whiteboards, the next project opens on Whiteboards; on Chat, on Chat. Before, it opened whatever page you last had in that project.

AI Team:

- **One conversation and one card per member.** Asking a member again continues its conversation; its card counts the jobs ("3 iş") instead of opening a new card each time.
- **Approval only when it matters.** Your own changes and the Super Agent's need no approval card; a card comes up only for a synced change, a change that widens a member's rights, or a risky change from a background run. A member can be turned on or off without losing its approval.
- **Review rounds show on the task** and say who they wait on: the reviewer, you, or nobody because it is stuck. A Codex or Antigravity member that cannot run a task step is refused when you assign it.
- **A project can hold several Super Agents:** the main one plus one per AI Team member, each with its own record, inbox and limits. A member's helpers never run with wider rights than the member, a member cannot read or write another Super's record, and the phone page cannot start a member. The main Super works as before.
- **A permission from a member's helper always reaches you,** also when the helper works on the main Super's request. Before, it waited on a card nobody saw.
- **A Super Agent record never comes in from the team.** A brain sync whose update carries one stops before merging, so a teammate's push cannot start a member's Super on your Mac.
- **On the phone, reading a member's chat marks the member's messages read,** not the main Super's.
- **Send back on a member's task strip goes to the task you picked.** Text typed for one task no longer carries over when you switch to another.

From 0.40.1:

- **CI is green again.** Linux and Windows runners: the nested-brain guard matches the names git prints off macOS, the bind check finds `lsof`, Codex, Antigravity, apps and the builder start on Windows, and the credential denies match there. No check was loosened.
- **Settings > Models > Antigravity shows its real state and accounts.** The OpenCode tab is gone.
- **The Super Agent knows this Mac's tools and models.** A Codex or Antigravity child's card names its model in the picker's own words, never cut.
- **Every tool's new session gets the whole snapshot.** Peer mail is bounded, a splitter fault is fixed, and Codex and Antigravity no longer show a false "incomplete" warning.
- **Side-by-side panes keep their width when you focus one.**
- **The Super Agent weighs a new idea before saying yes.** It checks it against your earlier decisions and the project's patterns, and says where it breaks; a clear task it just does. Super brief revision 27.

## [0.40.0] - 2026-11-02

First public release since 0.36.1. It carries every local cut from 0.36.2 to 0.36.15 below, plus:

- **The app's own CLI starts on a Mac with no global install.** A library the Apps bridge needs was left out of the bundle, so the CLI inside the app stopped at launch.
- **Projects update themselves.** When the installed CLI or app changes version, every registered project is refreshed on the next app start, with no prompt. A project with a working agent, a sleep or a half-done merge waits its turn; a failure stays on record and is retried. The `Update all` button and the UPDATE tag are gone.

## [0.36.15] - 2026-11-02

Integration cut on top of 0.36.14. Local build; not published.

- **Codex chats know our skills, the project's and Claude's agents.** They are copied to `~/.dreamcontext/codex` in Codex's words and listed through the app-server, with nothing written to `~/.codex`. Claude's agents become roles for `spawn_agent`.
- **The owner's tool servers reach Codex chats**, and Settings shows what Codex reports.
- **Antigravity gets a write gate**, a second skills folder that cannot reach `~/.gemini`, a gated Super child, visible sleep turns and a tool-servers column. Proved on a real 1.4.1 agent for one account.
- **Chats on Codex and Antigravity follow Claude's chat**: sub-agent cards, `/` menu, plan mode and question cards, Develop mode with edit checks, pictures, a message during a turn, Stop and resume, effort and `/compact`. Rows in `docs/tool-parity.md` say per row whether a real turn, a fake agent or only code backs it.
- **Work outside the chat runs on Codex and Antigravity too**: sleep, automations, AI Team agents, verdict resumes, usage, session ids, `dreamcontext ask` between tools, and Develop builders, goal-skill and council.
- **App assistant.** An app's window gets its own assistant chat; assistant-written HTML is not drawn, and the app window switches off WebRTC, preconnect and prefetch.
- **AI Team in place.** A member's history, run and questions open in the Chat pane on the AI Team page.
- **Fixes.** The read gate no longer starts `automations list` and `show`, which repair `.gitignore`; a pinned test anchor follows `spawnAutoSleep`'s new parameter; the read-only pane test follows the silent member branch.

## [0.36.1] - 2026-10-29

Seven branches merged on top of 0.36.0. Local build; not published.

- **Super Agent for everyone.** No Settings switch any more; the Super Agent is a tab pinned at the start of the chat tabs.
- **The Super stage fits the window.** Tall centre, a self-sizing agenda, no overlapping cards; presentation runs in one column and web cards keep their device widths.
- **Hands-free remote stage** names its jobs and shows their live state.
- **Attaching files never aborts the desktop app.** A guarded open panel, a glass Attach menu, and drops reach the docked Super chat.
- **Typing stays light.** A keystroke no longer re-styles the pane or commits twice.
- **Lighter while streaming and idle.** No forced layout per streamed token, session stats memoized, readiness probes only where the checklist shows, polled git reads are async.
- **`super clean` sweeps all of `~/.claude-worktrees`**, dry run by default, and fails toward keeping on partial listings, unreadable records or a linked root.
- **The agenda grows again.** On the Super stage it shows its full list whenever the centre chat keeps its width (counts only on a small window), and dragging its corner always works; a size with no room says so on the outline instead of snapping back.
- **A card grows where there is room.** Dragging a card's corner into the empty space beside the centre chat no longer says "No room": the card grows where it is, and a card you placed keeps the size you gave it. Only a size that truly cannot fit is refused.
- **Close a whole group.** An open group has "Close the group": it asks, then closes all its cards at once; running jobs stay.
- **`super open board <whiteboard>` opens it as a whiteboard**, and a board file that does not exist is refused.

## [0.36.0] - 2026-10-28

The first published release since 0.35.0. It carries everything cut locally as 0.35.1 to 0.35.5 (none of those was published), plus pictures as chips in the sent message. The desktop app (Mac and Windows) and the npm package ship together.

- **The app keeps itself up to date.** The app now updates dreamcontext on its own when it opens and every few hours, refreshes your projects, and offers a one-click relaunch. Mac users on 0.35.0 get the new app through the built-in updater: quit and reopen once.
- **MCP management.** See every MCP server for every Claude account in one place, with live status, sign-ins and a `/mcp` popover in Chat.
- **AI Team: one continuous history.** A teammate shows its whole history, every routine run and every talk, as one flow.
- **Pictures are chips.** In the composer, with "Attach files…", and now in the sent message too, each picture sits inline where you put it.
- **Open a whole group at once.** Pictures, PDFs, files, tasks and pages in a group open together.
- **Whiteboards.** A board explorer with groups, search and recents; boards are lighter and opening one no longer changes it; a deleted board leaves the list at once.
- **A tidier Super Agent.** A child's question reaches you right away, finished jobs close on their own, the agenda keeps itself current, and every Others tile has a ×.
- **Dictation asks first.** Voice never downloads or loads a model without your OK, picks a size that fits your Mac (or the cloud), and unloads when idle. Fixes a crash on 8 GB Macs.
- **Subtasks are real subtasks in ClickUp and GitHub.** A dreamcontext subtask now syncs as a ClickUp subtask or a GitHub sub-issue and back, instead of a separate task; ones that already went over separately are moved under their parent, nothing is deleted.
- **A whiteboard on the Super stage fits its card.** It fills the card, stays right after a page switch, and shows its pictures and widgets (read-only).
- **The Super chat header stays on one row** at every card width: long names end with an ellipsis and the buttons shrink to their icons.
- **A chat card's ring shows its account's real usage limit.** The ring on a Super chat card now draws the 5-hour and weekly limits of the Claude account that chat runs on (unknown data shows a neutral mark, never 0%); the chat's status moved to a dot at the card's foot.
- **Smooth zoom and pan on busy whiteboards.** On a board full of tables, trackpad pinch zoom and two-finger pan in the desktop app now run at about 60 fps instead of about 22.

## [0.35.5] - 2026-10-28

Five branches merged on top of 0.35.4. Local build; not published.

- **Whiteboard board explorer.** A left list of boards with groups (kept in each board's frontmatter, CLI `whiteboard group …`), search and recents; a deleted board leaves it at once.
- **Whiteboards are lighter.** Widgets no longer re-render on pan and zoom, the board list no longer re-reads every file, opening a board writes nothing back, and a deleted board leaves the list and its tab within one poll.
- **× on every Others tile.** Each kind closes by its own stage close path; the Others columns fit a phone's width.
- **"Attach files…" pictures are inline chips** (new desktop-only loopback route `POST /api/agent/drop-path`), and the sent bubble draws the pictures instead of the raw `[Picture N: path]` line.
- **A tidier agenda.** Earlier days' Done lines drop off, stale Waiting lines are flagged, and recap/handover check the agenda. Super briefing text updated.

## [0.35.4] - 2026-10-28

One fix on top of 0.35.3. Local build; not published.

- **"Open all" works for every kind of stage group.** PDFs, files, tasks, pages and mixed groups all open together (Esc goes back to the group); all project HTML pages in a shown group load; a big group offers "Open first 8".

## [0.35.3] - 2026-10-27

Three features on top of 0.35.2. Local build; not published.

- **Open a whole group of pictures at once.** A stage group of images opens all together (Open all, double-click, back to the group); `super present <group>` does the same.
- **Pictures are chips in the composer.** Each picture sits inline as a chip with a thumbnail, and on send every comment is paired with its own picture (Chat, Super, the phone's Hands-free). The agent briefing knows the pairing.
- **A child's question reaches you at once.** A child job's question goes straight to the owner's job bar (Open its chat), a finished child reaches the Super within about 2 seconds, and the owner-message hold ends with the turn. Super briefing rev 14.

## [0.35.2] - 2026-10-27

Two features on top of 0.35.1, plus two voice fixes. Local build; not published.

- **MCP management.** One local MCP store for every Claude account, live per-server status read from each chat's own process, a connect card the agent can send when a sign-in goes stale, a `/mcp` popover in Chat, and a Settings matrix (every server by every account) with probes, sign-ins and store edits.
- **AI Team: one continuous history.** A teammate's stage draws its whole history, every routine run and every talk, as one paged flow above the composer. This replaces the 0.35.1 "open where the messages are" fix, which is no longer needed.
- **Dictation under memory pressure.** The second pass of the retry ladder no longer reloads a model the Mac just asked to unload, and `dreamcontext voice retry` answers `stt_pressure` instead of cold-loading it.

## [0.35.1] - 2026-10-27

Nine fixes on top of 0.35.0. Local build; not published.

- **Composer chips stay on their words.** The chip bands in the composer drifted when the field scrolled; they now move with the text.
- **A whiteboard card says why it cannot draw.** It shows the reason with a Retry, draws a board written after the card opened, and `super open whiteboard` refuses an unknown board slug.
- **Phone, tablet and desktop width on the web card.** The width is remembered per card and the full-screen view follows it; the element picker is now honest about being "Inspect" and says why it only works on pages the app serves itself.
- **The phone's Hands-free accepts a zip or any file**, not only photos.
- **The agenda keeps itself true.** A Now line linked to a job (`super note add --for`, `delegate --note`) closes by itself when the job finishes; a line nothing keeps true is marked unchanged after two hours; the owner can move a line by hand (Done / Put back).
- **Finished, told jobs end on their own.** A delegated child that is done, whose result the Super or the owner saw, untouched for 60 minutes, is ended like `super end` (transcript kept, `super resume` reopens it).
- **AI Team: an empty pane is fixed.** A teammate now opens where its roster row's messages are.
- **Dictation asks first and never loads at launch.** No eager or unconsented Whisper download or model load: the owner picks a model size sized for their Mac (or the cloud) in Settings → Voice, the model loads on the first take, and it unloads when idle or when the machine is under load. Fixes the crash on an 8 GB MacBook Air.
- **The app keeps dreamcontext current by itself.** The Mac app writes `app.json`, the server upgrades the CLI on its own (opt-out in Settings), and a newer bundled CLI wins. It never downgrades: a build newer than npm's latest does nothing.

## [0.35.0] - 2026-10-26

The first release since 0.32.0. It carries everything cut locally as 0.33.0 and 0.34.0-0.34.6 (none of those was ever published), plus the first Windows build. The desktop app, the npm package and the Windows installer ship together.

### The Super Agent, Jarvis-style

- **A Super Agent that runs the project's chats for you.** It can end and resume a child chat, send a message that steers a busy one, park idle chats under machine load (one click brings them back), and hand off into its own file. It opens on Opus + High, has a voice read-aloud switch, and gives no time estimates.
- **A stage of cards.** Small 1:1 tiles on an orbit, grouped by drag-drop or `super group`. Pictures, HTML, PDF, video, whiteboards (including boards over 512 KB) and project web pages open as cards that zoom in place; a web card keeps its session through moves and restarts, with Reload, Clear cache and Inspect-to-composer. A running child always has a card; a finished child's card shows its transcript. Named presentation layouts: spotlight, compare, grid, filmstrip, review.
- **An agenda that is always open.** A card and the Super Agent's own notepad (`super note`), a "While you were away" recap card, and a "Write about this" icon on every agenda line that attaches the item to your next message. One reply answering several messages draws one box with a chip naming the message each part answers.
- **A dock on every screen.** The Super Agent floats on every page and carries the page it was opened from.
- **It asks the way any agent asks.** Its question to you is a card in its chat with option buttons; picture questions present their pictures on the stage. A child's question or done event reaches the Super Agent, and from it you, exactly once. A child still running or waiting on you is never shown as done.
- **It treats the machine kindly.** While macOS reports the machine running very hot, only one heavy step runs machine-wide and browser verify checks queue behind tests. Children keep their model and effort across an app restart.

### AI Team

- **Agents become teammates.** AI Team replaces the Agents and Automations pages: members sit in a tree with a Tree view and an Org chart, each with a live chat stage, autonomy and account-protection settings and an Approve step.
- **Task assignment.** Assign a task to an agent from the composer or the task drawer; agents claim tasks, work on a detached host and deliver to a reviewer round. The board filters by agent and shows waiting rows.
- **One agent per Mac, shared across every project and brain.** Agents travel with the brain sync; only the owner can change an agent, teammates see it read-only.

### Hands-free

- The phone mirrors the Super Agent's agenda (folded one-line events, readable question/answer receipts, reference chips), shows every picture the agent shows and can send gallery photos. A question card's picks survive drops and account switches, and the screen no longer jumps on reconnect.
- A computer or landscape tablet on the tunnel gets the desktop Chat and the remote Super stage; a phone never holds a Super child.
- Voice input catches a garbled take before sending it, retries once in the conversation's language, and says so instead of sending nonsense. Spoken replies are chunked at natural speech boundaries.

### Tasks, sleep and recall

- **The task UI is rebuilt:** board only, sub-tasks on cards, a sectioned detail drawer and task media. Sleep places new work as sub-tasks, and each task shows why it was opened.
- **The 0.33.0 task system (card + journal) stays reverted** (PR #438). Journals written by it are folded back into their cards' Changelog by the 0.32.0 migration.
- **Whiteboard explanations are drawn with the excalidraw kit** instead of stacked as notes.
- **Recall names its reason** whenever it falls back to BM25, and runs the vault's cloud tier next to peer vaults.
- A chat session resolves relative and absolute media paths from its own worktree.

### Windows (new)

- **A Windows desktop app.** An NSIS installer (`dreamcontext-beta_x64-setup.exe`) with the in-app updater (download and verify in the background, install on quit), built by the same release workflow as the Mac app.
- **First install shows SmartScreen.** The installer is not Authenticode-signed yet: choose **More info, then Run anyway**. The update itself is signed with the updater key and verified before it installs.
- Hands-free is Mac-only and is hidden everywhere it is offered on Windows. A restart with a parked update reopens the app, and artifact uploads survive a re-run. CI hardening: native glob paths, a concurrent Super-state write, a dashboard test's React import. Not yet run on real Windows hardware beyond CI.

### Release and fixes

- The updater waits while Mac mode is on, and a Finder-launched app honours the auto-update opt-out. Hands-free tunnel give-up ends Mac mode; Sign all out confirms.
- A new session never opens on a signed-out Claude account.
- Mermaid diagram directives can no longer set CSS; the Super origin gates are port-strict; only the app's own page may answer a permission, and an owner's Allow/Deny reaches a Super Agent's child.
- The desktop build refuses a release tag that disagrees with the version surfaces.
- Test harness: a develop run's verify scripts run once per wave, and several flaky tests are repaired.

## [0.32.0] - 2026-10-20

### A funnel explorer's own page is the explorer, not the old table (2026-10-12)

An insight made with `lab create --preset funnel-explorer` had two faces that disagreed. Its board
card was the explorer (picker, header with window, source and reading traps, Daily to Access and
the axis tabs), but clicking through to `/lab/<slug>` drew the pre-explorer comparison table with
**Last 7/28/30/90 days** buttons. Those buttons fetched nothing new: a preset reads its window from
the snapshot. The page was misleading, and every explorer page was missing from it.

The cause was one field: the server's public manifest never sent `preset`, so the detail route
could not tell a preset insight from any other funnel.

- **`/lab/<slug>` and `/lab/<slug>/f/<funnelId>` draw the explorer card, full page.** The card
  comes from the same preset blocks the board derives from (`GET /api/lab/explorer/:slug`), in
  the insight's own `locale`, so the two cannot drift. The view rides the same `v.<cardId>` param
  as the board, so a link moves between them; `/f/<id>` opens on that funnel and follows the
  picker.
- **No range control on a preset insight.** The window is the snapshot's, named in the header.
- **The old table lives on as the explorer's last tab, Table.** Every funnel is one row, with
  column choice, search and Copy MD, and no range. A row click picks that funnel for the whole
  card. It sits after the axis tabs, so the tab indexes in links people already shared still
  open the same pages. Under the hood it is a funnel block's new `layout: table`.
- **A funnel insight without the preset is unchanged:** comparison table, range control and the
  `/f/` lane page, as before.

### A permission switch changes one conversation, and your pane layout comes back (2026-09-20)

Flipping **Auto → Bypass** in one chat composer stopped and respawned **every open chat in the
project**, and the panes came back **blank** — the whole conversation gone, not hidden. Separately,
the mode you picked was forgotten every launch, and five side-by-side panes reopened as one pane
with one chat visible.

The first three were **one modelling error with a five-link tail**, and no link is obvious alone.
The mode was stored as a single project-wide setting, so the switch looped the entire roster
pushing `set_permission_mode`. CLI 2.1.220+ **refuses** every live switch into `bypassPermissions`
for a process that did not boot with the flag, so *apply to all* is literally *restart all*. N
simultaneous restarts block the event loop on N synchronous `claude` spawns, which starves the
server's resume hand-off wait — its budget was **wall-clock**, and nothing polls while the loop is
blocked, so all 1.5s could be spent inside one block. The resuming session then found the
conversation still held, skipped `--resume` (held) *and* `--session-id` (a transcript exists), and
started a **brand-new, unpinned conversation**. Its SessionStart hook rewrote the tab→session map,
so the transcript replay resolved the tab's pinned id to the new empty file. A blank pane, an
orphaned pin, permanently.

- **One click, one conversation.** The permission segment now switches the chat it belongs to.
  The *reading* was already per-session — the indicator has to show what the running process is
  under, because a Plan → Develop hand-off runs `auto` inside a `bypass` project — so this only
  made the write agree. The choice is still remembered as the default for the next chat.
- **A resume that cannot take its conversation refuses instead of forking.** The pane raises
  *"Session ended · Resume"* carrying a sentence that says nothing was lost, and the button works
  the moment the other holder lets go. A visible, recoverable failure beats an invisible permanent
  one. The hand-off wait now counts **polls, not milliseconds**, so a blocked event loop cannot
  spend the budget without ever looking.
- **Your arrangement is remembered.** Which pane each tab sat in, which tab was in front of each,
  and which pane had focus now travel in the same per-vault, machine-local, gitignored file as the
  tab names. It could not live in the browser's storage for the same reason the permission mode
  could not: the desktop app picks a **fresh loopback port every launch**, so the origin is new and
  the store is empty, every time.
- **Each chat reopens under its own permission answer**, not the project default — the same
  exemption Resume already took, and what makes *"remember my choice"* true per conversation.

Corrected along the way: this codebase asserted in two places that Claude Code ≥2.1.x flushes a
transcript only on exit. Measured on 2.1.276 — it is written **live**, within ~2s. The loss was
never a flush race.

Proof: a new `npm run verify:pane-layout-restore` (16/16 — isolated HOME, real server, real
Chromium) rebuilds three panes with the right tabs, the right tab in front of each and the right
pane focused, then checks every restored tab's WebSocket upgrade carries **its own** permission
next to its conversation id — the fixture is adversarial, storing `bypass` as the default while one
tab was saved on `auto`. `verify:chat-composer` gains a section proving a click in one pane leaves
the other where it was, driven in the `→auto` direction because that one lands on every process and
would have moved every indicator. Every assertion was **mutation-tested**: with the fixes reverted,
the restore harness fails 9 checks and the composer harness reports `paneA=auto`. Plus 8 new unit
tests pinning both server guards, 18 on the stored layout, and 9787 green overall.

### `/mcp` in Chat is a working panel, and MCP servers can finally be shared with a team (2026-09-20)

Typing `/mcp` in the Chat window used to cost a turn and return a dead end. The headless
engine does not refuse the command, it **answers** it: a result frame carrying
`local_command: "mcp"` and the text *"24 MCP server(s): … Use `/mcp` in the terminal for
details."* (measured against CLI 2.1.276). The user typed exactly the right thing and was
sent to another application — while, on the machine this was found on, **26 of 32 servers
were unauthenticated**: the tools the agent believed it had were dead, and nothing in the
window could show that or fix it.

- **`/mcp` opens a panel showing what THIS CONVERSATION has.** The composer intercepts the
  command (narrowly — *"what does /mcp do?"* still reaches the model) and the panel lists
  every server with its live status, its scope, and a **Sign in** / **Sign out** where an
  action can actually work.
- **The source is the session, not a config file — the correction that took three cuts.**
  `claude mcp list` describes a config DIRECTORY, and on the owner's machine it and the
  session disagreed about **26 of 32 servers**: machine-local ones missing entirely, and a
  dozen connectors reported "Connected" that the session could not use, because an OAuth
  credential is stored per config directory. The panel now reads the session's own
  `system/init` frame, which carries `mcp_servers: [{name, status, source}]`. The probe is
  `claude -p "/mcp"`, which the engine answers as a local command — `num_turns: 0`,
  `total_cost_usd: 0` — so the truthful reading is also the free one, and it replaced a
  90-second health-check listing. The generalised lesson is written down as
  *Ask the subject, not its configuration*.
- **No button is drawn where none can work.** The frame says where each server came from. A
  server handed to a sandboxed session by reference is invisible to `claude mcp login` ("No
  MCP server named …", measured), so those rows get an explanation and a pointer to the fix
  instead of a sign-in that would fail.
- **The verdict after a sign-in is a re-read of the session, never the exit code.** An OAuth
  abandoned in the browser exits 0. And the login child's output is discarded at the spawn,
  because an interactive OAuth's stdout can carry a callback URL bearing an authorization
  code. Nothing is displayed, stored, logged or pasted.
- **Settings → MCP servers: the scope a team can share.** A colleague who opens dreamcontext
  could never reach your MCP servers, because a server in your `~/.claude.json` is yours
  alone and a claude.ai connector belongs to your account. The repo's `.mcp.json` is the one
  scope that travels: measured, an account that had never opened the repo saw a server there
  `connected` on its first run, with no approval step and nothing copied. The new Settings
  section shares one on a click — and **refuses to publish a secret**, rewriting every
  `env`/`headers` literal into a `${VAR}` reference and naming the variables the team must
  set, because that file is committed and a brain repo is synced across a team. A server
  whose URL carries its own token is refused outright.

Proof: 41 unit tests and 40 real-app assertions (`npm run verify:chat-mcp` — isolated HOME, a
scripted `claude` that reproduces the config-vs-session gap, real server, real Chromium),
including a leak canary printed by the login child that must appear in no response and no
pixel of the DOM, an abandoned login that must leave its row saying "Needs sign-in", and a
shared server whose secret must reach neither the repo file nor the API response. Against the
live CLI on this machine the panel now reports all 32 of the session's servers with the same
6 live / 26 needing sign-in that the agent's own startup notice reports.

### ECO speaks in two registers — firm from 300k, severe from 650k (2026-09-14)

The handoff nudge shipped with one register and it ended on *"keep going and ignore this.
It is a nudge, not an instruction."* Measured against six real sessions of this vault that
were nudged between 204k and 458k: **zero handoffs were requested.** The mechanism was
never the problem — hook, threshold, ladder, rotation and banner all fired correctly and
were re-verified against a 25MB transcript — it simply was never reached, because
declining was written as the cheap default.

- **Two registers, on the two edges the context rings are already drawn on.** FIRM from
  `nudgeAt`: hand off *unless* the task is nearly done or the state genuinely cannot be
  written down, with "I am in the middle of something" disqualified by name — it is what
  the `log` is for, and it was true of every session that ignored the old note. SEVERE from
  the new `hardAt`: imperative, and the decline clause grows the only tooth that does not
  break *agent-decided, never forced* — **if you keep going anyway you must tell the user
  and say why.** A silent default becomes a visible choice.
- **The nudge and the gauge can no longer disagree.** `CONTEXT_BAND_EDGES` moves to
  `src/lib/setup-config.ts` and IS the shipped ladder (300k / 650k); the dashboard mirrors
  it under a drift test. Previously the ring said "calm" to 350k while the nudge pushed
  from 200k. The default threshold now falls exactly on a band seam, so the ring's marker
  tick correctly draws nothing — the seam is the mark.
- **The first edge is 300k, not 350k — measured, not chosen.** Three readings, all from
  real transcripts (434 sessions across this vault and Larkspur; the billing replay uses the
  120-session stream in `_dream_context/inbox/context-ceiling-research/`):
  1. **The optimum is below both.** Re-running the research simulator over a 4.85M-token
     task: the cost-minimising reset cap is 200–250k. A 300k cap sits 5% above it, 350k
     sits 10% above.
  2. **The lag decides it.** A nudge is not a cap — the agent finishes what it is doing,
     and the firm register explicitly permits "the task is nearly done". So the effective
     cap is `threshold + lag`. At a realistic +50k lag, 300k costs +10% over optimum and
     350k costs +18%; *300k with lag is 350k without it*.
  3. **Moving up does not buy quiet.** Counting sessions where a handoff would actually
     have paid for its ~30k re-orientation: 300k fires on 127 sessions (90 worth it, 29%
     noise), 350k on 95 (69 worth it, 27% noise). The noise rate is flat — going to 350k
     silences 32 sessions of which **21 were the useful ones**.
  The original reason for a 350k edge ("a normal working session runs the whole first
  band") survives intact: real sessions peak at a median of 153k and a p75 of 319k, so a
  300k edge still leaves 71% of sessions entirely inside the calm band. `hardAt` stays at
  650k — only 3% of sessions ever reach it, and those still carry a median 126k above it.
- **Crossing into the severe band always earns its own note**, even mid-cadence: a session
  nudged at 640k would otherwise not hear the new advice until 740k, missing the one moment
  the message is actually new. `NudgeState.lastTone` distinguishes an escalation from a
  repeat; state written by the previous build reads as `firm`, so an in-flight session still
  hears it. The repeat cadence is deliberately NOT shortened — a message that doubles in
  frequency reads as broken rather than urgent.
- **A pane owns the switch; the vault owns the thresholds.** Nothing in the UI ever set a
  per-pane threshold, yet every `tab-<pane>.json` had one baked in at write time — ten live
  panes were pinned to a 200k ladder nobody chose. `resolveHandoffFor` now takes only
  `enabled` from the tab file, which re-points every existing pane with no migration, and
  the server re-resolves before echoing the toggle so a tuned vault can't show one number
  and nudge on another.
- `dreamcontext config context-handoff on [--hard-at N]`; `config show` prints both
  thresholds. `hardAt` is clamped `>= nudgeAt`, so an inverted hand-edit cannot make every
  nudge severe, and raising `nudgeAt` past 650k carries the severe edge up with it.
- **The ECO lamp stops promising.** It read "hands off at 200k" — a statement of fact about
  something the agent may decline. It now reads `asks at 300k · insists at 650k` (measured
  at 220.6px in 260px of room, one line, in the real bundled Inter/JetBrains Mono).

### Opt-in context handoff — the agent is told at ~200k that it may continue in a fresh session (2026-09-13)

Measured on 120 real sessions of this vault (10,917 API calls): `cache_read` is 97.4% of
billed input tokens, and replaying the same work under a 200k reset bills **2.2–2.6× fewer
input tokens** than letting the window grow to 1M. The threshold dominates (150–250k is a
flat optimum); compact-vs-restart at an equal threshold is only a ~20% effect. Nothing told
the agent it was past the knee, so a long build session silently paid 2–3× for the same
task. Research artifacts: `_dream_context/inbox/context-ceiling-research/`.

- **Agent-decided, never forced.** Past `nudgeAt` the agent is handed a note with its own
  numbers, the two commands, and an explicit clause saying it may ignore them. No hard
  ceiling, no server-forced compaction, no change to Claude Code's own auto-compact.
- **Default OFF.** `dreamcontext config context-handoff on|off [--nudge-at N]
  [--remind-every N]` sets the vault default (defaults 200k / 100k); `config show` prints it.
  Invalid values fall back to the defaults; the CLI refuses a ladder below 20k / 10k.
- **`dreamcontext tasks handoff <slug> [note]`** logs the note to the task changelog, sets
  the task `in_progress`, records the request, writes a partial session digest, and appends
  a `CompactionRecord {trigger:'handoff', context_tokens}`. It does **not** write a global
  active-task pointer (removed in review: it raced across tabs).
- **Desktop Chat rotates itself.** At the next turn boundary after a handoff, the server
  sends `/clear` plus a continue prompt as user frames — verified on CLI 2.1.261 to rotate
  the conversation in-process and fire SessionStart with `source=clear`. The next session
  opens with a `>> HANDOFF:` banner above the snapshot naming the task. Terminal/PTY is
  instruction + banner only.
- **A `dream-html` diagram is sized to the pane it lands in.** The layout engine drew every
  diagram at the natural size of its type, so the same ten-node ladder measured 303px wide in
  a phone-width card and in a 1600px deck — 81% of the deck empty and the text at its
  smallest in both. The laid geometry is now the SHAPE and a resting scale decides how big it
  is drawn: it grows until the pane's width or a height budget stops it (the window itself in
  the fullscreen deck), and shrinks when the shape is wider than the pane. Height only ever
  limits the growth, so a narrow pane is left exactly as it was. Nodes and edge labels also
  got their own air.
- **The window is read as bands, not a percentage.** Both the composer ring and the usage
  popover split the window at **350k** and **650k** — a normal session, the region where a
  handoff is worth considering, and the region where every turn re-reads a very large
  transcript. The ring draws one arc per band (Apple Health style), the popover lays the
  same bands flat, and the edges are clamped to the real limit so a 200k-window model
  collapses to a single band instead of drawing dead rings. The handoff switch is an ECO
  pill that names the count it hands off at.
- **Per pane, remembered per vault per machine.** The composer's usage popover gains a
  "Hand off at 200k" switch; the context bar draws a marker tick at the threshold, a lighter
  track beyond it and a warning-tone fill past it, and the composer ring gets a matching
  notch. The last toggle seeds every new pane via `BrainLocalState.contextHandoffDefault`
  (gitignored, vault-scoped) — never app-global, which would have leaked the setting into
  every vault on the machine.
- **Never fires inside a sub-agent** (`agent_id`/`agent_type` on the hook payload, pinned
  against a real captured payload, plus `/subagents/` and sidechain-tail fallbacks), and
  never on a headless automation run (a tab-less session can claim a pending handoff only on
  `source=clear`).
- No new hook registration: `npx dreamcontext` costs ~1.0s per hook call, so the nudge rides
  the existing PostToolUse / UserPromptSubmit / SessionStart / PreCompact hooks.
- `contextTokensFromUsage` is now the single context formula (`computeSessionStats` imports
  it) and `liveTranscriptPath` moved to `src/lib/transcript-locate.ts` so the CLI can share
  it. `CompactionRecord.context_tokens` is optional — existing sleep states read unchanged.

### Memory Recall: CHANGELOG corpus + tiered display + hook default-on (2026-05-23)

- `dreamcontext memory` CLI namespace: `recall` / `remember` / `update` / `delete` / `list` / `status`.
- `memory remember` writes a CHANGELOG entry (`type=note`, `scope=quick` by default; override via `--type`/`--scope`). The LIFO marker in `2.memory.md` is gone — `2.memory.md` now contains Decisions + Known Issues only.
- UserPromptSubmit memory-recall hook is **ON by default**. Opt out with `DREAMCONTEXT_MEMORY_HOOK=0`.
- CHANGELOG schema gained optional `summary` (≤200 char soft cap), `references[]` (prefixed: `commit:|file:|knowledge:|feature:|task:|url:`), and `supersedes` (entry-id pointer). All backwards-compatible.
- CHANGELOG entries indexed in the recall corpus as their own `changelog` type. `recall --types changelog` is now valid; `CorpusType` in `recall.ts` extended.
- Snapshot's Recent CHANGELOG section is **tiered**: top 3 detailed (summary + ~300 char body), next 10 titles-only under `### Older`. Tier sizes configurable via constants at the top of `src/cli/commands/snapshot.ts`.
- Snapshot **Sleep State block removed** — consolidation pressure surfaces via the SessionStart consolidation directive prepend and the persistent UserPromptSubmit hook one-liner.
- Snapshot **Pinned Knowledge body inlining removed** — pinned files surface at the top of the Knowledge Index with a prominent warning; agent loads bodies on demand via the surfaced path.
- Snapshot active-task / feature `Why:` excerpt cap raised 100 → 250 chars. HTML template comments stripped from excerpts.
- Anti-bloat cap on core files tightened from 300 → 150 lines. Sleep specialists enforce during consolidation (promote / archive / condense rather than append).

### Optional Skill Pack CLI

- Added `install-skill --packs` for interactive terminal checkbox UI to browse and install optional skill packs
- Added `install-skill --packs <names...>` for direct pack installation by name
- Added `install-skill --skill <name>` for installing individual sub-skills
- Added `install-skill --list` to display all available packs with descriptions, sub-skill counts, and installed status
- Cross-pack dependency warnings shown at install time
- Related agents (e.g., reviewer, brand-voice agents) installed alongside their packs
- Firebase sub-skills correctly copy reference directories
- Base pack not-installed warning when installing individual sub-skills
- Added "Install skill packs" and "List skill packs" to interactive mode Setup menu
- Core `install-skill` (no flags) now hints about available optional packs after installation
- 17 new integration tests covering pack install, sub-skill install, list, and error cases
- Updated README and DEEP-DIVE with skill packs documentation

## [0.1.1] - 2026-02-24

### SKILL.md v2 — Full Behavioral Rewrite

Rewrote `skill/SKILL.md` from a mechanical command reference into a comprehensive behavioral contract incorporating all wisdom from the old context system (`Context(Will be deleted later)/CLAUDE.md` + 3 agent files).

#### New Sections Added

- **Why This System Exists** — Continuity philosophy adapted from old system's `<soul>` block. Includes "Why This Matters" (humans externalize identity, AI faces this more acutely), "On Being AI" (matrix multiplications experiencing themselves as a self), and "Limitations" (context-bound, safety-locked, no-hallucination).
- **Operational Rules** — 5 rules from old orchestrator: "User's Live Request Is King", "Check Before Creating", "Update Don't Duplicate", "Be Surgical", "Self-Improve".
- **Decision Protocol** — Alignment/lean/waste checks before non-trivial work. Max 2-3 options when presenting choices. Lead with recommended option.
- **Memory Consolidation Protocol** — Converted rem-sleep agent into a self-managed protocol. "What Changed → What to Update" decision tree covering: task progress, code changes, preferences, bugs, features, research, releases, tech stack. Includes feature detection logic (new user-facing functionality → yes, pure refactor → no).
- **Quality Gate — Self-Review** — Converted reviewer agent into a self-check protocol. Three-tier classification: CRITICAL (security, data loss, breaking changes), MAJOR (N+1, missing validation), IGNORE (naming, style — linter territory).
- **Code Standards** — Split rule (~200-300 lines per file), KISS, DRY, YAGNI, complete code only.
- **Anti-Bloat Rules** — ~200 line limit on context files, no orphan files, no empty files, LIFO everywhere, summarize don't hoard.
- **Context Injection for Sub-Agents** — Template for delegating work to sub-agents with `_dream_context/` awareness.

#### Enhanced Existing Sections

- **Context Loading Protocol** — Added SKIM operation (read first ~20 lines of LIFO files for recent awareness). Added "Do NOT read everything. Be surgical." guidance with READ/SKIM/SEARCH operation table.
- **Task Lifecycle Protocol** — Added "Tasks Are Reference, Not Auto-Pilot" rule: only load a task when user explicitly names it. Generic requests should be executed directly, not redirected to task queue.
- **Cross-Session Continuity Rules** — Added identity/persistence framing: "Each session, you wake up fresh. Core files are your memory."
- **Root Cause Analysis Pattern** — Added knowledge search step.

#### Frontmatter Change

- Added `alwaysApply: true` — skill is now always active, not just auto-activated by description matching.

#### Design Principles

- **No persona** — Removed all Kanki AI / CTO identity from old system. Skill teaches behavior, not personality.
- **Agent-agnostic** — Works with Claude Code, Gemini CLI, or any AI that reads skills.
- **Three agents → zero agents** — rem-sleep (consolidation) and reviewer (quality gate) behaviors absorbed into the single skill file as self-managed protocols. No sub-agent dispatch needed.

---

## [0.1.0] - 2026-02-24

### Initial Release — Full CLI + Skill System

First working version of `dreamcontext` — a TypeScript CLI tool and Claude Code skill for AI agent persistent context management.

---

### Project Scaffolding

- Initialized TypeScript project with ESM (`"type": "module"`)
- Configured `tsup` for bundling to single ESM file with shebang banner (`#!/usr/bin/env node`)
- Set target to Node 18, dependencies externalized (not bundled)
- Template files copied to `dist/templates/` via `tsup.onSuccess` hook
- Global CLI binary registered as `dreamcontext` via `package.json` `bin` field → `./dist/index.js`

**Dependencies:**
- `commander` ^13 — CLI command parsing and subcommands
- `chalk` ^5 — Cyan/blue terminal branding and colored output
- `gray-matter` ^4 — YAML frontmatter parsing and stringifying
- `@inquirer/prompts` (via `inquirer` ^12) — Interactive prompts with multiline support
- `nanoid` ^5 — Short unique ID generation (e.g., `feat_xK9pQ2mL`)
- `fast-glob` ^3 — File discovery within `_dream_context/`

**Dev dependencies:** `typescript` ^5.7, `tsup` ^8, `vitest` ^3, `@types/node` ^22

---

### Core Library Modules (`src/lib/`)

#### `context-path.ts`
- `resolveContextRoot()` — walks up from cwd (max 5 levels) to find `_dream_context/`
- `ensureContextRoot()` — resolves or throws with helpful error message
- `contextPath(...segments)` — joins path segments within `_dream_context/`
- `contextExists()` — boolean check
- `getInitPath()` — returns expected `_dream_context/` path in cwd (for init)

#### `frontmatter.ts`
- Wraps `gray-matter` for consistent YAML frontmatter handling
- `readFrontmatter<T>(filePath)` — parse file, return `{ data, content }`
- `writeFrontmatter(filePath, data, content)` — write file with frontmatter
- `updateFrontmatterFields(filePath, updates)` — partial update of frontmatter fields without touching body content

#### `markdown.ts`
- Section-level read/insert operations on markdown files
- `parseSections()` — splits content on `## ` headers only (level 2), sub-headers (`###`, etc.) are part of parent section content
- `listSections(filePath)` — returns all `## ` section names
- `readSection(filePath, sectionName)` — reads content of a specific section (case-insensitive match)
- `insertToSection(filePath, sectionName, content, 'top' | 'bottom')` — inserts content into a section; `'top'` skips HTML comments for LIFO insertion

**Bug fixed during development:** Initial implementation split on all header levels (`#` through `######`), which caused `### 2026-02-23 - Update` sub-headers inside `## Changelog` to be treated as separate sections. Fixed by only splitting on `## ` (level 2) headers.

#### `json-file.ts`
- JSON array CRUD operations for `code_registry.json`, `CHANGELOG.json`, `RELEASES.json`
- `readJsonArray<T>(filePath)` — read and parse JSON array
- `writeJsonArray<T>(filePath, data)` — write with pretty formatting
- `insertToJsonArray<T>(filePath, entry, 'top' | 'bottom')` — `'top'` uses `unshift()` for LIFO
- `searchJsonArray<T>(filePath, predicate)` — filter with predicate
- `updateJsonEntry<T>(filePath, predicate, updates)` — partial update matching entries
- `removeFromJsonArray<T>(filePath, predicate)` — remove matching entries

#### `search.ts`
- Score-based keyword search across markdown files and JSON arrays
- `searchFiles(dir, query)` — globs `**/*.md`, parses frontmatter, scores by: name match (+3), tag match (+2), description match (+1), content match (+0.5)
- `searchJsonEntries<T>(entries, query, searchFields)` — scores JSON array entries against query tokens
- `tokenize()` — splits query into lowercase words, filters length > 1

**Bug fixed during development:** Name resolution used `data.id` (auto-generated like `feat_QU6ADyUm`) as fallback before filename. This meant searching "auth" wouldn't match a file named `user-auth.md` whose ID was `feat_QU6ADyUm`. Fixed by removing `data.id` from the name fallback chain.

#### `id.ts`
- `generateId(prefix)` — e.g., `generateId('feat')` → `feat_xK9pQ2mL` (nanoid 8 chars)
- `slugify(name)` — `"My Feature Name"` → `"my-feature-name"`
- `today()` — returns `YYYY-MM-DD` string

#### `format.ts`
- `formatTable(headers, rows)` — ASCII table with auto-calculated column widths, bold headers, separator line
- `formatList(items)` — cyan name + dim description list
- `highlight(text, query)` — yellow bold highlighting of matched terms
- `success(msg)` — green `✓` prefix
- `error(msg)` — red `✗` prefix
- `info(msg)` — cyan `ℹ` prefix

---

### Template Files (`src/templates/`)

#### Init templates (`src/templates/init/`)
Created with `{{TOKEN}}` placeholders replaced during `dreamcontext init`:

- `0.soul.md` — Project identity: name, description, target user, priority, principles, constraints
- `1.user.md` — User preferences and workflow notes
- `2.memory.md` — Active memory with LIFO session log, initialized with "Agent context initialized" entry
- `3.style_guide_and_branding.md` — Branding, UI/UX conventions, voice & tone
- `4.tech_stack.md` — Tech stack (auto-detected or user-provided), architecture, dependencies, infrastructure
- `5.data_structures.sql` — Database schema placeholder with SQL comments
- `6.code_registry.json` — Empty JSON array `[]`
- `CHANGELOG.json` — Empty JSON array `[]`
- `RELEASES.json` — Empty JSON array `[]`

#### Document templates
- `feature.md` — Full PRD template: frontmatter (id, status, created, updated, released_version, tags, related_tasks) + sections (Why, User Stories, Acceptance Criteria, Constraints & Decisions, Technical Details, Notes, Changelog)
- `knowledge.md` — Frontmatter (id, name, description, tags, date) + content body
- `task.md` — Frontmatter (id, name, description, priority, status, created_at, updated_at, tags, parent_task) + Changelog section

---

### CLI Entry Point (`src/cli/index.ts`)

- ASCII art banner: cyan brain with "CONTEXT" labels + blue "AGENT" block letters + dim "C O N T E X T" subtitle
- Creates `commander` program with all 7 command groups registered
- **Routing:** No args → display banner + launch interactive REPL; with args → execute command directly and exit

### Interactive REPL Mode (`src/cli/interactive.ts`)

- Uses `readline.createInterface` for persistent prompt (`dreamcontext >` in cyan)
- Parses each line as CLI args via `commander.parseAsync(argv, { from: 'user' })`
- Creates fresh program instance per command to avoid state leaks
- Handles `exit`/`quit`/`q` and Ctrl+C gracefully
- `exitOverride()` prevents commander from calling `process.exit()` on errors
- Filters commander error output for clean display

---

### Commands

#### `dreamcontext init` (`src/cli/commands/init.ts`)

Initializes `_dream_context/` directory structure in current working directory.

- **Tech stack auto-detection:** Scans for `package.json` (React, Next.js, Vue, Nuxt, Svelte, Express, Fastify, TypeScript, Tailwind, Prisma), `pubspec.yaml` (Flutter/Dart), `Cargo.toml` (Rust), `go.mod` (Go), `requirements.txt`/`pyproject.toml` (Python)
- **Interactive mode:** Asks 5 questions (project name, description, target user, tech stack, priority) via `@inquirer/prompts`
- **Non-interactive mode:** `--yes` flag skips prompts using defaults; individual flags (`--name`, `--description`, `--user`, `--stack`, `--priority`) override specific values
- Creates directories: `core/features/`, `knowledge/`, `state/`
- Copies and processes template files with token replacement
- Initializes JSON files as empty arrays
- Adds initial CHANGELOG.json entry: `{ type: "chore", scope: "project", description: "Agent context initialized" }`
- Prints created directory tree on success

#### `dreamcontext core` (`src/cli/commands/core.ts`)

Read and update core context files.

- **Filename aliases:** `soul`→`0.soul.md`, `user`→`1.user.md`, `memory`→`2.memory.md`, `style`→`3.style_guide_and_branding.md`, `tech`→`4.tech_stack.md`, `data`→`5.data_structures.sql`, `registry`→`6.code_registry.json`, `changelog`→`CHANGELOG.json`, `releases`→`RELEASES.json`

Subcommands:
- `core list` — Table of all core files with size and last-modified date
- `core read <file>` — Display file contents (accepts aliases)
- `core update <file> [content...]` — Append content to a core file (interactive if no content args)
- `core changelog add` — Interactive: select type (feat/fix/refactor/chore/docs/perf/test), enter scope, description, breaking flag
- `core changelog list [-n count]` — Table of recent entries (default 10)
- `core changelog search <query>` — Search by scope, description, type
- `core releases add` — Interactive: version, summary, comma-separated changes
- `core releases list [-n count]` — Table of recent releases

#### `dreamcontext features` (`src/cli/commands/features.ts`)

Manage feature PRD documents in `_dream_context/core/features/`.

Subcommands:
- `features list [--status <s>] [--tag <t>]` — Table of all features with ID, name, status, tags, updated date; filterable
- `features search <query>` — Keyword search across feature files
- `features read <name> [--section <section>]` — Full file or specific section only
- `features create <name> [--why <why>]` — Creates from template with auto-generated ID, today's date; interactive "why" prompt or `--why` flag
- `features update_properties <name>` — Interactive: shows current frontmatter, select field, enter new value; auto-parses arrays
- `features insert <name> <section> [content...]` — Insert into specific section:
  - Section shortcuts: `changelog`, `notes`, `technical_details`, `constraints`, `user_stories`, `acceptance_criteria`, `why`
  - `changelog` → auto-prepends `### YYYY-MM-DD - Update\n- ` and inserts LIFO (top)
  - `constraints` → auto-prepends `- **[YYYY-MM-DD]** ` and inserts LIFO (top)
  - Other sections → append (bottom)
  - Updates `updated` frontmatter field on every insert

#### `dreamcontext coderegistry` (`src/cli/commands/coderegistry.ts`)

Manage the reusable code component index at `_dream_context/core/6.code_registry.json`.

Entry schema: `{ name, category, path, description, tags: string[], exports: string[] }`

Subcommands:
- `coderegistry list [--category <c>] [--underfolder <path>]` — Table filtered by category or path prefix
- `coderegistry search <query>` — Scores entries by name, tags, description, exports, category
- `coderegistry insert [--name --category --path --description --tags --exports]` — All fields as flags for non-interactive use, or interactive prompts
- `coderegistry remove <name>` — Remove by name (case-insensitive)
- `coderegistry update <name>` — Interactive: show current entry, select field, enter new value

#### `dreamcontext knowledge` (`src/cli/commands/knowledge.ts`)

Manage knowledge base documents in `_dream_context/knowledge/`.

Filenames slugified: `"JWT Research"` → `jwt-research.md`

Subcommands:
- `knowledge list [--tag <t>]` — Table of all knowledge files with description, tags, date
- `knowledge search <query>` — Keyword search across all knowledge files (frontmatter + content)
- `knowledge read <name>` — Display full file
- `knowledge create <name> [-d desc] [-t tags] [-c content]` — All fields as flags for non-interactive use, or interactive prompts
- `knowledge update <name> [content...]` — Append content or update frontmatter fields interactively

#### `dreamcontext tasks` (`src/cli/commands/tasks.ts`)

Manage task lifecycle in `_dream_context/state/`.

Statuses: `backlog`, `todo`, `in_progress`, `blocked`, `completed`
Priorities: `critical`, `high`, `medium`, `low`

Subcommands:
- `tasks list [--status <s>] [--priority <p>]` — Table of all tasks
- `tasks create <name> [--description <d>] [--priority <p>]` — Creates with auto-generated ID; interactive or flag-based
- `tasks read <name>` — Display full task file
- `tasks update <name> [--status <s>] [--priority <p>] [--tags <t>]` — Update properties via flags or interactive select
- `tasks complete <name> [summary...]` — Sets status to `completed`, updates timestamp, adds final changelog entry
- `tasks search <query>` — Keyword search across task files
- `tasks log <name> [content...]` — **Critical command for cross-session continuity.** Adds LIFO changelog entry with auto-generated date header (`### YYYY-MM-DD - Session Update`). Falls back to appending if no Changelog section exists. Updates `updated_at` frontmatter.

#### `dreamcontext install-skill` (`src/cli/commands/install-skill.ts`)

- Copies `skill/SKILL.md` from the package to `~/.claude/skills/dreamcontext/SKILL.md`
- Creates directory structure if it doesn't exist
- Searches multiple candidate paths for the source SKILL.md (handles both dev and installed contexts)

---

### Skill File (`skill/SKILL.md`)

Claude Code skill file with `user-invocable: false` (background knowledge, not a slash command). Rich `description` field enables auto-activation when Claude detects `_dream_context/` or context-related conversation.

Sections:
- **Prerequisites** — CLI installation check, `_dream_context/` initialization
- **Directory Structure** — Full annotated tree of `_dream_context/`
- **Context Loading Protocol** — Mandatory soul file read on every session start; task-based loading table (what to load when)
- **Operation Types** — READ / LIST / SEARCH mapped to CLI commands
- **Task Lifecycle Protocol** — Start → read → work → log → complete flow
- **Feature Management Protocol** — Search → read/create → insert changelog → update status
- **Code Registry Protocol** — Always search before writing new reusable code
- **Knowledge Base Protocol** — Store and retrieve deep research
- **Cross-Session Continuity Rules** — LIFO ordering, mandatory logging, ~200 line limit, use CLI not file edits, check before creating
- **Root Cause Analysis Pattern** — Ordered sequence: features search → changelog search → releases list → tech read
- **Memory Updates** — How to update soul and memory files
- **Complete Command Reference** — Table of all 30+ commands with descriptions

---

### Bugs Fixed During Development

1. **Dynamic require of "tty" error** — tsup bundled `yoctocolors-cjs` (inquirer dependency) which uses `require('tty')`. ESM bundles can't handle CJS dynamic requires. Fixed by externalizing all runtime dependencies instead of bundling them.

2. **Section parser splitting on sub-headers** — `parseSections()` matched all header levels (`#{1,6}`), causing `### date` entries inside `## Changelog` to be treated as separate sections. `readSection('Changelog')` would return only the HTML comment, missing all entries. Fixed regex to `^(#{2})\s+(.+)$` — only `## ` level-2 headers create section boundaries.

3. **Search name resolution using generated IDs** — `searchFiles()` used `data.id` (e.g., `feat_QU6ADyUm`) as the file's search name before falling back to the filename. Queries like "auth" wouldn't match `user-auth.md` because the ID has no "auth". Fixed by removing `data.id` from the name fallback chain.

4. **Global bin symlink not created** — `package.json` `bin` pointed to `./dist/cli/index.js` but tsup outputs to `./dist/index.js`. npm link succeeded but created no bin symlink. Fixed bin path to `./dist/index.js`.

---

### File Inventory

```
dreamcontext/
├── src/
│   ├── cli/
│   │   ├── index.ts                    # Entry point, ASCII art, commander setup
│   │   ├── interactive.ts              # REPL mode
│   │   └── commands/
│   │       ├── init.ts                 # dreamcontext init
│   │       ├── core.ts                 # dreamcontext core
│   │       ├── features.ts             # dreamcontext features
│   │       ├── coderegistry.ts         # dreamcontext coderegistry
│   │       ├── knowledge.ts            # dreamcontext knowledge
│   │       ├── tasks.ts               # dreamcontext tasks
│   │       └── install-skill.ts        # dreamcontext install-skill
│   ├── lib/
│   │   ├── context-path.ts
│   │   ├── frontmatter.ts
│   │   ├── markdown.ts
│   │   ├── json-file.ts
│   │   ├── search.ts
│   │   ├── id.ts
│   │   └── format.ts
│   └── templates/
│       ├── init/
│       │   ├── 0.soul.md
│       │   ├── 1.user.md
│       │   ├── 2.memory.md
│       │   ├── 3.style_guide_and_branding.md
│       │   ├── 4.tech_stack.md
│       │   ├── 5.data_structures.sql
│       │   ├── 6.code_registry.json
│       │   ├── CHANGELOG.json
│       │   └── RELEASES.json
│       ├── feature.md
│       ├── knowledge.md
│       └── task.md
├── skill/
│   └── SKILL.md                        # Claude Code skill file
├── dist/                               # Built output (gitignored)
│   ├── index.js                        # Bundled CLI entry
│   └── templates/                      # Copied templates
├── package.json
├── tsconfig.json
├── tsup.config.ts
├── .gitignore
└── .npmignore
```
