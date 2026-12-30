# Brain-Repo Sync — Merge Rules & State Machine

Authoritative spec for `dreamcontext brain sync` / `/dream-sync` (github-cloud-collaboration-brain-repo-sync,
plan v3.3). The CLI (`src/lib/git-sync/*`) implements everything on this page.

## 1. Modes

- **`full-repo`** — cloud sync ON: the WHOLE project (code + `.claude/` + `_dream_context/`) is the
  synced unit, pushed to the project's own `origin` on the CURRENT branch. Full auto-sync: fetch →
  merge → commit → push. Enabled via `dreamcontext brain enable` or the Settings toggle (requires a
  GitHub `origin`).
- **`in-tree`** (default) — cloud sync OFF: the brain is nested inside the code repo. **Commit-only —
  NEVER auto-pushes.** The scrub gate still runs before every in-tree commit — an in-tree commit
  lands in the code repo's history and can be pushed to a public OSS remote by the user's own normal
  `git push`.

## 2. Cloud-sync master switch (v3.3)

`brainRepo.enabled` (explicit) always wins. Absent ⇒ derived: **ON** iff the project is already
GitHub-connected (code repo's `origin` is a `github.com` URL, OR `taskBackend==='github'`) — **OFF**
otherwise (new/unconnected projects stay off until the user runs `dreamcontext brain enable` or
flips the Settings toggle). Enabling flips the mode to `full-repo`; disabling reverts to `in-tree`.
When OFF: `sleep done` skips the whole block with one dim line, the session-start pull is never
spawned, and `brain sync` returns `action:'disabled'`.

## 3. Tracked vs local — machine-local excludes under `_dream_context/`

In `full-repo` the whole project is staged with `git add -A` at the project root, so the project's
own `.gitignore` must exclude the machine-local brain runtime + secrets (prefixed `_dream_context/`).

| Path | `taskBackend=local` | `taskBackend=github`/`clickup` |
|---|---|---|
| `core/**` (soul/user/memory, features, CHANGELOG.json, RELEASES.json, taxonomy.json, objectives/) | tracked | tracked |
| `knowledge/**` | tracked | tracked |
| `overrides/**` | tracked | tracked |
| `state/*.md` (tasks) | tracked (source of truth) | gitignored (local mirror; issues/ClickUp are source of truth) |
| `state/.config.json`, `.active-version.json`, `.migrations.json` | tracked | tracked |
| `state/.secrets.json`, `.sleep.json`, `.sleep-history.json`, `.agent-sessions.json` (and `.agent-sessions.*`), `.super-agent.json` (and `.super-agent.json.*`), `.super/`, `.session-digests/`, `.sleep-runs.jsonl`, `.handoff-log.jsonl`, `.session-titles.json`, `.agent-session-map/`, `.active-task`, `.tool-handoff/`, `.run-sessions/`, `.peer-mail/`, `.sleepy-chat.json`, `.conflicts/`, `.brain-merge/`, `.version-check.json`, `.auto-upgrade.json`, `.brain-local.json`, `.lab-prefs.json`, `.tasks-map.json`, `.tasks-sync.*`, `.tasks-queue.json`, `.obsidian/`, `tmp/`, `**/.env`, `**/.DS_Store` | gitignored | gitignored |
| `_dream_context/tmp/` and the project's own `tmp/` (scratch; what was tracked before stays shared, and a `!/tmp/<folder>/` line in the project's `.gitignore` lets a folder through) | gitignored | gitignored |
| `lab/**` (insights + cache) | tracked | tracked |
| `lab/credentials.json` / `lab/credentials.*` (except the tracked `credentials.example.json`) | gitignored | gitignored |

A gitignore line never untracks a file an older install already committed, so the Super and
session files (the Super record and `.super/`, the session rosters, and `SESSION_LOCAL_PATHSPECS`
in `src/lib/super/pull-guard.ts`: sleep state, sleep history, digests, titles, the handoff log,
peer mail) also leave the INDEX: in every sync's stage pass and on `dreamcontext update`
(migration 0.40.2, every run, which also re-asserts their ignore lines below a teammate's `!`
line; the file stays on disk), matched in any letter case. A push whose commits still carry one
is repaired when those commits touch only the brain folder and the top `.gitignore` (an old
install's checkpoints): they become one commit on top of the remote without the files. A code
commit is never squashed: the push waits (`session-files-held`). When the remote has no such
branch (a first push) only the tip is checked; older history is the owner's to clean. A
pull never stops for them, since an old install rewrites its tracked copy on every sync: under
the sleep-state lock, the merge parks this Mac's copies, takes every session path out of the
index (a modify/delete conflict on one included) and the other Mac's copy off the disk, then
puts this Mac's back (`src/lib/git-sync/session-merge.ts`). A copy goes back only over nothing,
the team's version or its own bytes; a newer write of this Mac is kept and the copy stays in the
park folder. A park a crashed sync left is replayed at the start of every sync. An install still
on the old version deletes its clean tracked copy when the removal arrives: code cannot reach it,
so the release note asks every teammate to update before syncing. `state/.sleep.json` keeps each
session's last reply and the bookmarks caught from it, so a committed one carried the owner's
Super agenda to a teammate (2026-11-07); when it leaves the index, sessions whose transcript is
not on this Mac (and their bookmarks) move to `state/.sleep.json.foreign-<time>`.

The `_dream_context/.gitignore` is built by `buildBrainGitignore(taskBackend)` and the project-root
excludes by `ensureFullRepoGitignore(projectRoot, taskBackend)` (both `src/lib/git-sync/brain-repo.ts`),
written gitignore-first before every whole-project stage; `ensureLocalOnlyArtifacts` re-asserts the
`_dream_context/.gitignore` after a clone/pull. `CLAUDE.md` and `.claude/` are plain files at the
project root and sync natively — no separate brain repo, no platform-layer symlinks.

## 4. Credential supply (GIT_ASKPASS — decision F)

The token is NEVER embedded in a remote URL, env, or argv. Every networked git call runs inside
`withGitCredentials(token, fn)` (`src/lib/git-sync/credentials.ts`):

1. Token written to a fresh `os.tmpdir()` file, created 0600 **atomically at write**
   (`writeFileSync(path, token, { mode: 0o600 })`), belt-and-suspenders `chmodSync`.
2. Child env: `GIT_ASKPASS=<askpass.cjs>`, `DREAMCONTEXT_ASKPASS_TOKEN_FILE=<tmp path>`,
   `GIT_TERMINAL_PROMPT=0`. Every call also passes `-c credential.helper=` to disable any
   persisted helper (osxkeychain etc).
3. `fn(env)` runs the actual git call.
4. `finally`: the tmp file is unlinked — even if `fn` throws.

`askpass.cjs` prints `x-access-token` for a username prompt, and the tmp file's token otherwise.

## 5. Token resolution (decision D)

`resolveBrainSyncToken(projectRoot)` = `resolveGitHubCredential({ projectRoot, purpose: 'brain' })`,
the ONE resolver every GitHub path shares: this project's own `github.token` (unless demoted for
brain) → the app's sign-in (`~/.dreamcontext/.secrets.json`) → env (`GITHUB_TOKEN`/`GH_TOKEN`).
Env last: a stray shell token never overrides the account a collaborator signed in as. A dead or
forbidden project token heals onto the sign-in and is demoted, never deleted.

## 6. Scrub gate (decisions — BLOCK vs WARN)

Runs before EVERY commit: in-tree commits, the full-repo whole-project push, and after every merge
(a merge can reintroduce a secret).

- **BLOCK** (aborts everywhere, loudly, non-zero exit): GitHub PAT/OAuth tokens, AWS/Google/Slack/
  OpenAI/Anthropic/Stripe keys, private-key headers, 3-part JWTs.
- **WARN** (non-blocking in every FOREGROUND mode — a human is present to judge): home-directory
  paths, generic `token = "..."` style assignments.
- **Headless pull-only is effective-`--strict`**: because NO human sees a background auto-commit
  before it can be pushed, pull-only treats a WARN hit as blocking too — it refuses the auto-commit
  and returns `blocked-scrub` with a "looks sensitive — review and run `brain sync` manually" notice
  surfaced at the next session start. Foreground `auto`/`push-only`/`--resume` keep WARN
  non-blocking.

## 7. Deterministic merge rules (per file class)

| File class | Rule |
|---|---|
| `core/CHANGELOG.json` | Set-union by fingerprint = hash(`date`+`type`+`scope`+`description`). Dedupe, sort date desc (LIFO). No entry lost. |
| `core/RELEASES.json` | Union by `version`/`id`. Same key both sides → field-merge: union `features[]`/`tasks[]`/`changelog[]`; scalars (`date`/`summary`/`status`/`breaking`) — non-empty side wins. |
| `state/*.md` (tasks) | **Furthest status wins** (`todo < in_progress < in_review < completed`) + **changelog LIFO union** (dedup by normalized text) + sections and fields one side changed. Both changed one section or field, differently: held, the next sleep joins them. |
| `state/.config.json` | `people[]`/`packs[]`/`platforms[]` union; `peopleIdentity` key-union; other scalars — "ours" (local) wins on conflict. |
| `core/taxonomy.json` | Union tag entries per facet. |
| `knowledge/**` (incl. `knowledge/features/**` — features are typed knowledge) | **Clean union via `merge3Bodies` ONLY when no section was touched differently by both sides.** Otherwise (§8) the note merge of §11 writes it; one it cannot write is held (§9). |
| `apps/<slug>/**` (app data, the `app-data` lane) | **Never text-merged** (`-merge -diff` in `.git/info/attributes`), resolved before the prose lane, never deferred. Detail below. |
| anything else | Clean union, else held (§9). Code is never merged semantically: always held. |

**The `app-data` lane.** An app's shared hand-made data (the paths its manifest declares shared
and the owner approved, under `_dream_context/apps/<slug>/`) travels with the brain; git's general
staging and merging never touch `apps/`, so its files enter and leave git only through sync's
app-data exchange. Every merge writes and reads back the attribute line `/<prefix>apps/** -merge
-diff` first (no line, no pull). The unit is a file. When both sides committed a change to the same
file, the lane puts the TEAM's version into the index AND onto disk for the duration of the merge
(so the merge result never pushes mine over theirs). Once the
merge has ended, mine is put back on disk, theirs is stored aside, and the path is marked `conflict`:
not sent, counted on the app card, until a person picks with `dreamcontext apps data resolve <slug>
<path> --theirs --confirm` (or `--mine`). On a modify/delete conflict the side that did not delete goes
into the index. Unsent local changes and colliding untracked files are set aside before a merge and
put back however it ends (commit, abort, or the first sync after a crash). **These files are
never held and never merged as text**, by a sync or by sleep.

**The sync does** every JSON class above, task status/changelog, clean markdown unions and the note
merge. **The next sleep does** whatever is left (§9). No sync waits for an agent or a person.

## 8. The C1 discard contract (why some files are not settled by a rule)

`merge3Bodies` (`src/lib/task-backend/merge.ts`) is **remote-always-wins and never fails**: when
both sides changed the SAME section differently, it silently returns the remote version and
records the section name in `conflictSections`. Writing that "resolution" to disk would silently
throw away the local author's words. So the wrapper (`mergeMarkdownDoc`,
`src/lib/git-sync/semantic-merge.ts`) is stricter:

- `conflictSections.length > 0` → `{ merged: null, needsAgent: true }` — **the CLI writes nothing**;
  the section-overlap is real disagreement, not something a heuristic should silently arbitrate.
- `conflictSections.length === 0` → the union is safe and is written directly.

## 9. Held files (2026-12-23: what two people changed at the same place waits for sleep)

A file no rule and no note merge can settle does not stop the sync. It becomes a **hold**. The records,
the drafts' decisions and the landing record live in the checkout's own git folder
(`.git/dreamcontext-sync/`): a commit cannot plant one, and they move with the folder.

- **Mine stays on this disk**, where it was. **The branch carries the team's version.** Everything
  else syncs on.
- **The held gate:** a commit that leaves this Mac carries, at every held path, exactly the team's
  version the hold stands against (read from the remote at that sync). An agent's `git add -A && git commit` is put right with one more
  commit; a push that would still break it is refused.
- Reasons: `both-changed`; `kept-out` (this Mac's copy holds a secret; sleep leaves it until the
  secret is gone); `busy` (somebody kept writing the file while the merge landed).
- A hold ends in two ways: this disk equals the team's version at two syncs in a row, or sleep
  settles it.
- **Once it ended, nothing is guessed** from the file's name or from how alike two texts are. Only my old
  text itself, byte for byte (each one this disk had while the file was held), is held when it comes
  back (a stash, an open editor), under whatever name and on whatever branch, also as a copy made on
  purpose. Once: when sleep was shown that text and decided, it is never asked about again. An empty file,
  `[]` and `{}` are not asked. When the version that question ended with is deleted in the same commits (I
  moved mine over it), that file is a question of its own. Known limits, the team's text is in git's history
  in each: the old text with even one letter changed goes out as an ordinary edit; so does one sleep decided
  on, and one whose file is spelled another way by then (`App` for `app`). It is asked after each checkpoint and at the one door every push goes through.
- **One question, one name.** A merge looks for renames as git does, and one without a question lands with
  them. With a file in question the whole merge is made once more without them: every path stands
  for itself. The team moved `app.ts` to `z.ts` and I changed `app.ts`: `z.ts` simply arrives, `app.ts` is the
  question. My change waits under the old name for one sleep; the draft says where the file seems to have gone
  (a hint, no code acts on it), sleep puts the change into that file and ends the old name with `--take team`.
  A held text of mine that turns up under another name while the question is open is a question there too.
- **Sleep's answer is written only over a version sleep was shown.** The writer compares first: when the
  team has a newer version by then, nothing is written and the file waits for the next sleep.
- **While it is open, the question is about the text, not the branch** (`followQuestions`, the one place that decides it):
  my held text on another branch that has the team's version (merged, renamed, a new branch) is held
  there too, committed or not; the first branch keeps its own hold, which ends when that branch is
  gone. An edit that already has the team's change in it is an ordinary edit and is sent. When the very
  line in question was written anew and nobody can tell from which text, it is held until the next
  sleep, unless a sync saw the team's text there since the last switch. A branch that never had the
  team's version is not asked: an edit there is sent.
- **What the hold stands against** is always the version this branch has on the remote; the gate never
  writes another one there.
- **When the branch got another version of a held file on this Mac** (feature merged, squashed or
  cherry-picked into it here, not sent yet), nothing of that branch is written, merged or sent: `noop`,
  the note says `<branch> waits` and names the file. The next sleep joins the file, then the sync goes
  on: the versions of the team's the branch met (`met`) are in the draft; all of
  them and mine are compared with the base at once, and a place where any two differ shows every one
  under its own name (`mine`, `before`, `team, 1 of 2`, `team, 2 of 2`): join it like any other. A file
  I deleted gets such a draft too, of the team's versions alone. Every file is
  compared line by line here, a note's frontmatter and a JSON of ours too: a field two versions set
  differently is marked, never picked (a JSON field two versions ADD at different lines is not seen: both lines stay). `--take team` is refused when there is more than one version: `--take team-2` takes that one as it is.
  Where no place is in question code writes the join itself. A merge a teammate made counts like any
  commit of theirs (it may hold a text written while resolving a clash), and takes the place of the
  versions it grew from. A step back to the file's older text is a change too: where one version of the
  team's went back and another still has the change, the place is marked. `sleep start` and the
  writer of a settled file ask again what got into the branch since the team's commit the hold was last
  compared with (`teamFrom`), so a branch merged, pulled or pushed by hand after the last sync, or while
  the sleep works, is seen; a draft made without it is dropped and the next sleep
  starts over. Where no such commit is known (a hold of an earlier version), what the remote's branch has
  now counts as not met. A commit is mine only when this Mac's own
  git log says it was committed here. A merge the log does not know whose text is the one on this disk
  is mine or a teammate's (mine is in a stash): it counts as a version, and hides none. If the note speaks of a secret, that comes out of the file first. It is never guessed from the
  text which version a branch should have: a guess could take a teammate's line off the remote.
- A joined text is written only on top of the exact state it was computed from (branch, both originals,
  the file on the disk, checked as it is written, under the lock); anything else keeps both and waits
  for the next sleep. A record nobody can read stops the sync.
- **A file where the other side has a folder** cannot be held: both stay whole, mine beside it as
  `<name>~mine` (or the team's as `<name>~team` when sleep settles it, also where I made a file or a link of
  the folder it is in: `src~team/app.ts`). What git ignores and is in the
  way of a team file goes to `kept/`, never under a name that would be sent.
- A submodule both sides moved is held by its commit; sleep takes the newer one. Where the team put a
  submodule in place of a file I changed, the newer of the two stays; the file is in `kept/`. Text that is not
  UTF-8 is never joined: the newer change stays, both originals are kept. Where the hold met several
  versions of the team's and only some are such text, or mine is none (a submodule, a picture), none is
  picked: the draft names every one, and `--take mine` or `--take team-<n>` ends it. What is taken is
  what is written: a submodule's commit is checked out (refused at once when it is not on this Mac), a
  text goes beside my submodule as `<name>~team`.
- Both originals and the base are in `state/.brain-merge/kept/<day>/` for 30 days after it settles.

**Sleep settles it.** `sleep start` settles what code can (a merge with no question left, a picture:
the newer change, an edit against a delete: the edit) and writes a draft with both versions marked for
the rest; the packet's "Held files" block lists them; the sleep agent (`sleep-coordinator`, on memory
V1 `sleep-state`) edits each draft and runs `dreamcontext brain held settle`. A live edit made
meanwhile wins and the file waits for the next sleep. The team's version never replaces a file I
touched in the last hour. `sleep done` writes one changelog entry naming the files.

## 10. What a sync does, in order

1. Takes the brain lock (`state/.brain-merge/.lock`: pid, run, step, time limit). A lock whose
   process is dead, or that is far over its limit, is taken over; a living one inside its limit
   answers `locked` and names who holds it.
2. Finishes what a killed run left: a half landing goes forward (or back when the branch moved), its
   side folder and git lock files go. Only bytes git itself wrote are ever replaced.
3. Refuses, touching nothing: `user-merge-in-progress` (a merge the user opened: no report of ours),
   `detached-head`. A merge an OLDER version left open: taken back when 12 hours old, and step 5 makes
   it again. Every text a person wrote in it is copied to `kept/` and read back first, then put back
   in its place; when that cannot be proven nothing is changed and the sync says so. Stopped half way and
   nothing touched since: the next sync goes on. A file or a commit changed since: it does not go on; each
   file that is not my own version is a question, and one note names them and the kept texts. Younger, it
   answers `already-awaiting-agent`, or `code-conflict` when it holds code files.
4. Fetches, applies what sleep decided, commits this Mac's own changes (the checkpoint).
5. Makes the merge in a **side worktree** in the machine's local folder: the rules of §7, the note
   merge, the holds, the scrub, the merge commit.
6. **Lands it in one step**: files, index and branch move together. A file edited since the
   checkpoint, or a new commit, starts it again; after three starts such a file is held.
7. Pushes the checked commit by its id through **the one door** (`push-door.ts`: sync, `--push-only`,
   `--continue`, the retry and the boards). The door asks the address it pushes to, at that moment,
   which commits it has, never `refs/remotes/`; the scrub then reads EVERY version of every commit it
   does not have, not only how the files look at the end. No answer: nothing is sent. A secret only in an earlier version (of a file no longer held): the unsent commits
   become one without it, as long as the project's code is the team's in the end; with code still to
   send the push waits and the note says how (`git reset --soft <remote>/<branch>`, one new commit).
   Every git call has a time limit; the whole run has one.

`state/.brain-merge/sync-run.log` has a line for every step, timeout, takeover and recovery.

## 11. The note merge, and the two old flags

A markdown file (`knowledge-md`, `feature-md`, `other`) both sides changed in the same section: a
tool-less model call writes the file that carries both sides; when it fails, is unavailable or the
4-minute budget is spent, `git merge-file --union` does, with the frontmatter merged key by key
(`updated*` takes the later stamp). The result must parse. `DREAMCONTEXT_BRAIN_AUTO_MERGE=0`: such a
note is held instead. `DREAMCONTEXT_BRAIN_MERGE_MODEL=off`: the union only.

- **`--continue`** commits an open merge an older version left (needs its `MERGE_HEAD`).
- **`--resume`** is a normal sync that also clears an older version's pending flag.
- `--headless` is accepted and changes nothing.

**What a rule of §7 cannot take.** A rule never answers with one side's text missing and nothing said. A
file one side deleted or renamed (boards and agents excepted: the copy that is left stays), broken JSON and a
task header nobody can read are held and asked about; so is a task where both changed one section or one
field, each to something else, and a task or note whose joined text lacks a line both still have. Where another rule had to choose (both changed one card of a board), the side
it did not take is in `state/.brain-merge/kept/`, whole, and the sync's note names the file.

## 12. Pull-only

Fetch; checkpoint under effective-`--strict` scrub (§6: any hit returns `blocked-scrub`); the same
side merge and landing; never a push. The dashboard's on-open pull can pass `noCheckpoint`: a dirty
folder is left as it is and the pull is skipped (a held file does not make it dirty).

## 13. Non-fast-forward push race (C4)

`push` rejected, or the remote's branch is not the one just fetched → `fetch` → the same side merge and landing → retry the push **at most once**.
Still rejected → a loud `GitSyncError` (this is the one case that's allowed to surface as a thrown
error rather than a typed `SyncResult`, since two failed pushes in a row means something
operationally wrong, not a normal conflict).

## 14. Commit author tiering (amendment 2)

**M1 tier (default):** let git resolve its own `user.name`/`user.email`. If unset, fall back to
the fixed `dreamcontext-sync <noreply@dreamcontext.local>` author (passed explicitly via
`GIT_AUTHOR_*`/`GIT_COMMITTER_*` env) — a commit never fails on a missing git identity, and M1
takes zero forward dependency on M3. **M3 tier (adds, does not replace):** once a GitHub login
exists, `mapLoginToPerson(login)` swaps in the resolved `person:` identity on top.

## 15. Manual UI checklist (dashboard — appendix)

Verify by hand: device-flow login (shows `user_code`, opens `verification_uri`) AND the PAT-paste
fallback, both with the scope disclosure visible; the **Cloud sync toggle** turns whole-project
sync on (400 `no_origin` if the project has no GitHub `origin`) and off (reverts to `in-tree`);
the team-updates badge shows N after a teammate pushes, driven by a background fetch (the badge
endpoint itself makes no network call in the request path).

## 16. full-repo hardening (2026-07-08) — refuse/defer/recover, never mangle

`full-repo` mode makes the WHOLE project repo the synced unit, so the engine touches real code
and the user's own git state. Five extra guarantees on top of the base merge contract:

- **Detached HEAD → refuse.** `full-repo` syncs the CURRENT branch (`git.currentBranch`); on a
  detached HEAD there is no branch to push. The engine returns **`detached-head`** ("check out a
  branch") instead of falling back to `main` (which would push detached commits onto the team's
  `main`). Brain-only modes keep their fixed `main` and never call `currentBranch`.
- **The user's own merge ≠ a team handoff.** The reentrancy guard (§10.2) distinguishes them by
  the conflict report's presence. A `MERGE_HEAD` with no report is the user's own `git
  merge`/`rebase` → **`user-merge-in-progress`**, never `already-awaiting-agent`.
- **Code is never merged semantically.** A conflicted path OUTSIDE `_dream_context/` is classified
  **`code`** and held (§9): my version stays on my disk without markers, the team's on the branch.
  Sleep joins it only when the two changes plainly stand side by side, else it takes the team's.
- **Generated files are never a code conflict (`derived`).** A conflicted path outside
  `_dream_context/` that dreamcontext GENERATES (a pattern's `.claude/commands/pattern-*.md` shim,
  every side carrying the shim marker) takes one side
  (theirs, or the side not deleted), and every merge commit (the side merge, `--continue`)
  first rewrites the pattern shims from the MERGED patterns and stages them, so the command always
  matches its source. The pattern itself goes the prose path. An open merge an older version left with only derived `codeConflicts` is
  taken back and made again by the next sync, without the 12 hours. A hand-written command
  (no marker) stays `code`.
- **Locally-ahead HEAD pushes.** `autoSync` now proceeds (not `noop`) when HEAD is ahead of the
  remote even with a clean tree and remote-not-ahead — e.g. after the human finishes a code-conflict
  merge natively. Without this those commits would be silently stranded.
- **Auto-checkpoint transparency + opt-out.** The pull-only dirty-tree checkpoint reports
  `checkpointed` + `checkpointSha` (identifiable message, undo via `git reset --soft <sha>^`). The
  dashboard's on-open pull can pass **`noCheckpoint`** (the "auto-checkpoint on open" preference off) →
  a dirty tree is left UNTOUCHED (the pull is skipped) instead of auto-committing WIP.

**Failure classification (`src/lib/git-sync/failure.ts`).** Every thrown `GitSyncError` (and a
token-shaped `no-remote`) maps to a SPECIFIC failure + recovery, never a generic "sync failed":
`auth` → Reconnect GitHub; `permission` → names the repo + Contents-write scope; `network` →
"you're offline, will retry" (passive); `push-rejected` (non-fast-forward twice) → Retry sync;
`unrelated histories` → manual. The `/api/brain/sync` route returns these as `action:'error'` +
`failure` (200, so the UI renders the recovery affordance). No local work is ever lost — the bar is
that every failure is surfaced clearly and offers a concrete next step.

**Scrub is MANDATORY over EVERYTHING pushed.** In addition to the staged-commit scrub, EVERY pushing
path goes through `sendCommit` (`push-door.ts`), which runs **`scrubCommitRange`** over exactly the
commits the remote says it does not have (a new address or a branch deleted there: all of them). So commits made OUTSIDE our staged-commit path (a
human-finished code-conflict merge, any locally-ahead work) can never reach the remote unscrubbed. A
block there aborts the push, loudly.

**Scrub-block guidance.** `blocked-scrub` surfaces each `scrub.blocks` entry (file/line/rule); for a
file whose name marks it a local secret/config (`.env`, `credentials*`, `*.pem`, …) the dashboard
offers one-click **add-to-`.gitignore`** (`POST /api/brain/scrub/ignore`, server-revalidated). A real
source file is refused — the secret must be removed, not the file un-tracked. The path is rejected if it
contains gitignore metacharacters (`! # * ? [ ]`) or control chars: a leading `!` is a NEGATION that
would UN-ignore an already-excluded secret, so it can never be written.

**Mixed conflicts keep both records.** When one merge conflicts on BOTH a code file (human) and a brain
prose file (agent), the report records `codeConflicts` AND the agent `deferred` snapshots — the prose
conflict is never silently dropped.

**Status `mergeKind`.** `GET /api/brain/status` returns `mergeKind: 'agent' | 'code' | 'user' | null`
(+ `codeConflicts[]`) so the dashboard shows the right banner: Resolve-with-AI (agent), resolve-in-editor
(code), or finish-your-git-merge (user).
