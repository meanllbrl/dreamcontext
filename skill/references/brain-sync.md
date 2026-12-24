# Brain sync (GitHub cloud sync for the whole project)

The one reference for **cloud sync** — what it is, the two modes, how it's set up, how it authenticates, what it syncs, the cross-machine / cross-OS setup, and how to diagnose it when it silently stops. This is a *different* feature from **cloud task sync** (ClickUp/GitHub Issues — tasks only) and **federation** (read-only recall across your own separate projects — nothing is copied), and from **linked repos** (pointers to the bare code repos a brain governs — name+URL shared with the team, the local path machine-only; linking never clones, pushes, or pulls the target). Say so if the user conflates them.

**Guide the user into this** the moment they say *"use this with my team / on another machine," "share the brain," "sync my project to GitHub."* Do NOT answer "we don't support that" — this is the feature.

## What it is

The project (your code + `.claude/` + the brain under `_dream_context/`) is synced to the project's **own GitHub repo** and kept in sync across people/machines. Local markdown + JSON on disk stays canonical (local-first); **git is just the transport**, not a new database. Merges are **agent-assisted and semantic**: the CLI resolves what code can, merges overlapping *prose* with a model, and **holds** the rest until the next sleep joins it. No sync ever leaves an open merge or asks anybody.

A **master switch** (cloud sync ON/OFF) gates everything: `dreamcontext brain enable` / `brain disable`, resolved and shown by `dreamcontext brain status`. There is one shared, whole-project model — `.claude/` and `_dream_context/` live in the code repo and travel together, so there is no separate brain repo and no symlink layer to maintain.

## The two sync modes

Mode lives in `_dream_context/state/.config.json` under `brainRepo.mode`. **Anything not `full-repo` resolves to `in-tree`.**

| Mode | Git root | Remote | Branch | What lands on the remote | Auto-push? |
|---|---|---|---|---|---|
| **`full-repo`** | the **project root** (the whole project is the repo) | the project's own `origin` | the **current** branch (never assumes `main`) | the **entire project** — code + `.claude/` + `_dream_context/` nested inside it | **Yes** |
| **`in-tree`** (default) | the project root | — | — | nothing pushed — **commit-only**, stages `_dream_context/` and commits locally | **No, never** |

- **`full-repo`** is cloud sync turned ON: the whole project folder is the synced repo (brain nested under `_dream_context/`, plus root `CLAUDE.md` / `.claude/`). It **refuses on a detached HEAD** (`detached-head`) and force-writes machine-local excludes into the project-root `.gitignore` before every sync so secrets/lock files never get staged by `git add -A`.
- **`in-tree`** is the safe default (cloud sync OFF): it commits the brain alongside your code but **never pushes** — turn cloud sync on to promote it to `full-repo`.

**Turning it on/off:** cloud sync is the master switch. Enable it from the **dashboard** (Settings → Brain → Cloud sync toggle; server route `POST /api/brain/settings`) or the CLI (`dreamcontext brain enable`). Enabling requires the project to already have a GitHub `origin` (it errors `no_origin` otherwise) and flips the mode to `full-repo`; disabling reverts to `in-tree`.

## Set it up (CLI)

```bash
# 0. Sign in FIRST: Settings → GitHub → Connect in the app (see Auth for the resolution order).
#    Headless/CI only: dreamcontext config github-token "$(gh auth token)"   (advanced, per-project override)

# 1. Make sure the project has a GitHub origin (full-repo pushes to it).
git remote add origin https://github.com/<you-or-org>/<repo>.git   # skip if it already has one

# 2. Turn cloud sync ON — flips the project to full-repo (whole project → origin, current branch).
dreamcontext brain enable

dreamcontext brain status                        # verify: mode full-repo, remote, resolved cloud-sync switch
```

Every push uses the **same resolved token**, so set the token (or be logged into dreamcontext for the global store) *before* enabling. (PowerShell/cmd have no `$(…)` — use `dreamcontext config github-token <token>` or set `GITHUB_TOKEN`.) Because the whole project is the synced unit, `CLAUDE.md` and `.claude/` are already at the project root and sync natively — nothing extra to wire up.

## Auth — how sync authenticates (NOT gh, NOT the keychain)

**The normal way is the app's GitHub sign-in: Settings → GitHub → Connect** (browser approval, no token to make). Every GitHub path (brain sync, the GitHub task backend, launcher clones, app sharing, linked repos) resolves ONE credential, `resolveGitHubCredential` (`src/lib/git-sync/auth-store.ts`), in one order:

1. this project's own token, `_dream_context/state/.secrets.json` → `github.token` (advanced: Settings → GitHub → Advanced, or `dreamcontext config github-token`), unless it is demoted for this purpose
2. the app's sign-in, global `~/.dreamcontext/.secrets.json` → `github.token`
3. env `GITHUB_TOKEN`, then `GH_TOKEN` (env-only CI keeps working; a stray shell token never overrides the sign-in)

**Dead tokens heal themselves.** When GitHub refuses the project's own token and the sign-in differs, the request is retried once with the sign-in. If that works, the project token is DEMOTED (a sha256 marker in machine-local `.brain-local.json`, never deleted): a 401 demotes it for every purpose, a 403 only for the purpose that got it. A rate-limit 403 never switches token. Entering a new project token restores its priority. The sign-in's own 401 raises the one `needsReconnect` flag (fingerprint-checked under a lock); only a success of the sign-in clears it, and every surface then offers one-click **Reconnect**.

**The `gh` CLI and git credential helpers are never consulted** — helpers are actively disabled on every networked git call (`-c credential.helper=`), and the token is handed to git only through a `GIT_ASKPASS` helper pointed at a fresh **0600** temp file (never in the remote URL or argv). `.secrets.json` is written **gitignore-first** (the write aborts if it can't be ignored) and chmod **0600**.

> **Required scope (this bites people):** sync **pushes repo contents**, so the token needs classic **`repo`** scope, or a fine-grained PAT with **Contents: read & write** on the project repo. `config github-token` writes the SAME per-project store the GitHub-Issues *task* backend uses — but a fine-grained **Issues-only** token (enough for task sync) will authenticate that and yet **silently fail every push**. When in doubt, use a classic `repo` token or a fine-grained PAT that includes Contents:write.

## Shared vs machine-local config (important)

- **`state/.config.json` — SYNCS** across machines/teammates. It holds the `brainRepo` block: **`mode`, `enabled`, `autoSync`**. Consequence: **an explicit `mode` or `enabled` propagates to everyone** on the next sync — they are a *shared* decision, not per-machine.
- **`state/.brain-local.json` — MACHINE-LOCAL** (gitignored). Runtime bookkeeping: `lastFetchAt`, `pulledUpdates`, `pendingAgentMerge`, `needsTaskSync`, `codeRepoPath` — **plus `activePersonSlug`**, this machine's person pin (`dreamcontext people whoami --set <slug>`). This is what keeps two machines from clobbering each other's sync state, and it is why **machine identity never enters the synced brain**: the roster is shared, who is at *this* keyboard is not.
- **Session files — MACHINE-LOCAL, even when an old install committed them**: `state/.sleep.json` (each session's last reply and its bookmarks, so the Super's Waiting on you), sleep history, digests, titles, the handoff log and peer mail leave the index in every sync and on `dreamcontext update`; a push whose commits carry one is repaired when they are the brain's own, and waits (`session-files-held`) when they hold code; a pull keeps this Mac's copy and never writes another Mac's. Another Mac's sessions found in a tracked sleep state are set aside in `state/.sleep.json.foreign-<time>`. Rules: `skill-sync/references/merge-rules.md` §3.
- **`people/people.json` — SYNCS**, and merges as a key **union** (see Conflicts below). `people/<slug>.md` sync as ordinary prose.
- **Retired:** the `people` roster key in `.config.json` was removed in 0.23.0. The merger deletes it unconditionally, so a pre-0.23 teammate cannot re-introduce a ghost roster. (`peopleIdentity` — the ClickUp/GitHub id side-table — is untouched and still unions.)
- **`enabled` resolution:** an explicit `true`/`false` in `.config.json` wins (and is shared). If **absent**, it's **derived per-machine** — ON iff this machine is GitHub-connected (local `origin` is github.com, OR `taskBackend=github`), else OFF. So the *default* is per-machine; an *explicit* toggle is global.

## Lifecycle — when sync happens

- **Session start:** a **detached, non-blocking** `brain sync --pull-only` fires in the background (only when `enabled` + mode `full-repo` + `autoSync`; honors `DREAMCONTEXT_BRAIN_SYNC=0`). Its results land on the **NEXT** session (you see the previous pull's `pulledUpdates`).
- **`sleep done`:** runs `brain sync` (fetch → merge → commit → push) when `autoSync` is set, in a background child (then the task sync, report in `_dream_context/tmp/sleep/sync.log`), and prints its report when it lands within the 90 s budget; past it, it finishes in the background. **Sync failure never fails sleep**, and no conflict pauses it (below).
- **24 hours without a full sync (desktop app):** the app's server checks every registered project every 10 minutes. One with cloud sync on, `full-repo` and `autoSync` whose last full sync on THIS machine is a day old (`lastFullSyncAt` in `state/.brain-local.json`, stamped by any sync that pushed or found nothing to send or take) runs `brain sync --strict --headless` in the background, through the app's own node, but only when something waits (a change or a commit to send, fetched team commits not taken in, a stuck lock; any change counts, no size threshold; a held file does not count). Nothing waits = skipped quietly and checked again later; team changes still arrive by the session-start pull. Never while an agent works there (a chat or child mid-turn, a sleep, a half-done git operation): the next check tries again. What two people changed never stops it (below). A scrub block (WARN counts, nobody watches), the user's own open git merge or a held push is never forced: the owner is told ONCE in Waiting on you with the one step to finish, it is tried again a day later, and the line closes by itself once any sync of that project lands. A lock stuck for a day is told the same way. A failure (network, auth) waits an hour. `DREAMCONTEXT_BRAIN_SYNC=0` turns it off. No setting: 24 hours is the rule.
- **Manual, any time:** `dreamcontext brain sync` (flags: `--pull-only`, `--push-only`, `--strict`, `--continue`, `--resume`, `--json`: one `{"action","note"}` line, `--headless` is still accepted; every sync behaves the same). `--continue` / `--resume` only finish a merge a version before 2026-12-23 left open.
- **Commit messages** (so you can recognize them): `chore: sync project (dreamcontext)` (full-repo), `chore(brain): sync` (in-tree commit-only), `chore(brain): merge team updates` (auto-merge), `… (agent-resolved)` (after a `--continue`), `… (auto-merged, nobody waiting)` (the sync merged a note both sides changed).

**People merge in two different lanes.** `people/people.json` is **deterministic**: the CLI merges it as a **key UNION** across machines (`version` = max, roster keys unioned, ours wins on a shared slug, `emails[]` unioned) — because two teammates adding two different people must not lose one of them. **Caveat: there is no tombstone.** `people rm` deletes a row locally, and a teammate whose roster still lists that person **resurrects them on the next sync** — remove them on both sides. `people/<slug>.md` (the constitutions) ride the **`'other'` prose lane** instead: one writer per file makes real conflicts rare, and when they do happen they resolve as prose, exactly like a knowledge doc. `state/.brain-local.json` — which holds this machine's active-person pin — is gitignored and never travels.

**Conflicts: nobody waits and nobody is asked (owner, 2026-12-23).** Every sync (after a sleep, daily, at session start, the button, by hand) does the same:
- **The merge is made in a side folder** and lands in one step, so the project folder never holds an open merge, conflict markers or an unmerged file. A sync that is killed or hangs is finished by the next one; every git call has a time limit.
- **By code:** JSON (changelog/releases/config/taxonomy/**people**), task `.md`, whiteboards, generated files. **Notes** both sides changed in the same `##` section: a model writes the file carrying both sides, else git's line union keeps every line; frontmatter merges key by key. `DREAMCONTEXT_BRAIN_AUTO_MERGE=0` turns the note merge off (the note is then held), `DREAMCONTEXT_BRAIN_MERGE_MODEL=off` keeps the union only.
- **Everything else is a HELD FILE** (code, other JSON, scripts, a picture, an edit against a delete): your version stays on your disk, the team's stays on the branch and the remote, and all other files keep syncing. Both originals and the base are kept 30 days in `state/.brain-merge/kept/`. The **next sleep settles it**: `sleep start` settles what code can and writes a draft for the rest, the sleep agent joins the drafts, the sync sends the result as an ordinary edit, and one changelog entry names the files. A file where the other side made a folder: both stay, one of them as `<name>~mine` or `<name>~team`; an ordinary file from then on.
- `dreamcontext brain held list` shows them. A commit of a held path never sends your version over the team's: the sync puts the team's back on the branch, also on another branch you carried the file to. "<branch> waits: <file> is held here" means this branch got another version of that file that is only on this Mac (a merge made here): sleep joins it and the next sync goes on; if the note speaks of a secret, take it out of the file first. **A held file can make `git checkout <branch>` refuse: it is an unsent version of somebody's work, never discard, stash away or `git checkout --` it.** To settle one by hand, leave it to the next sleep.
- A file with a secret stays on this Mac (held as `kept-out`) while the rest syncs; it is joined once the secret is gone.
- A merge an older version left open is finished by the first sync once it is 12 hours old; a file settled by hand inside it is kept as written.

A **scrub gate** runs before every commit and push (BLOCK always stops it; WARN stops only under `--strict` or a pull-only), over every version inside the commits the remote does not have (asked of it at that moment, also for `--push-only`): a secret deleted again in a later commit still counts. Brain-only commits then become one without it by themselves; with project code in them the push waits and the note says the way out.

**App data: the team's hand-made data travels, the rest stays.** What a team makes by hand in its apps (favourites, notes, records) builds up in the brain and everyone on the same brain sees it. An app's data folder is `_dream_context/apps/<slug>/`; the agent that builds the app declares in its manifest's `data` field which paths are shared and which local, and the owner approves once on the Apps page (per path; unticked = excluded). The `/apps` skill has the rules.
- **What travels:** only approved shared paths of an app registered on this Mac, and only in **`full-repo` with cloud sync on**. In `in-tree` nothing under `apps/` is ever committed. Cache, fetched data, personal and secret data, `.env`, app settings and backups never travel; publishing an app to other brains never carries data.
- **One door:** git's general staging and merging never touch `apps/` (both ignore layers stay in place). App files enter and leave git only through sync's own app-data exchange, file by file. `dreamcontext apps data <slug>` shows what would go and what is held.
- **Held files** stay on this Mac with a reason, counted on the app card: `db_file` (a database, by name or by its first bytes), `name` (a dotted part, `.env*`, an instruction name such as `CLAUDE.md`), `not_plain` (a symlink or a non-regular file), `writing` (changed in the last 3 s; the next sync takes it), `not_approved_here`, `conflict`, `host_limit` (one file over 100 MB: GitHub refuses any single file this big, so it stays here and everything else syncs). dreamcontext's own size is never a reason: shared data of any size syncs, push and pull alike; above 25 MB of team data for one app the app's page and `brain sync` warn that it is large and slows team sync. A push GitHub refuses for a file over 100 MB (one committed by hand) ends the sync with that path and the way out, which takes it out of every unpushed commit (`git reset --soft <remote>/main`, `git rm --cached -- <path>`, `git commit`).
- **A late approval still gets the team's files**: a Mac whose app did not accept the team's files when they arrived (no `data` field yet, "Keep it local", an unticked part) has them in git but not on disk. Once the owner approves the path here, the next sync (or his Share click itself) brings every such file back from HEAD; a file of his own on that path, a tombstone or an open conflict is never overwritten.
- **Back-door gates:** a push whose commits carry an app file this Mac would not send (a hand `git add -f`, a DB or symlink blob, a delete with no app delete behind it) is held with `app_data_held`; a pull carrying a symlink, a gitlink, a case-twin name, an instruction name or a DB stops (size never does), and local data does not change.
- **Unit is a file; mine stays.** When both sides changed the same app file, my version stays in place, the team's is stored aside, the path becomes `conflict` (not sent) and the inbox says so; a person picks (`dreamcontext apps data resolve <slug> <path> --theirs --confirm`, or `--mine`, after the owner says which in chat). App files never text-merge and are never held. A team file for a path this Mac calls local, or for an app with no declaration, is stored aside instead of landing in the data folder.
- **A missing file is never a delete.** Only the app's own `dc.data.remove` deletes a shared file for the team; more than 20 deletes in one sync are not sent and the inbox asks. A team delete is backed up first; unsent local changes are set aside before the merge and put back however it ends.
- **The app pauses while a team pull lands:** its backend stops, its page shows "data is coming from the team" and its data calls answer `paused_for_sync`, for a few seconds. A merge the user opened by hand is never touched, the app card names the command that ends it.

## Cross-machine / cross-OS setup

The project is portable, but each machine needs a few things right. **The #1 real-world failure is a machine with no token — sync then silently no-ops.**

- **Every machine needs its own sign-in.** `.secrets.json` is gitignored, so no credential travels with the repo. On each new machine sign in once: **Settings → GitHub → Connect** (headless: `dreamcontext config github-token "$(gh auth token)"` or `GITHUB_TOKEN`). No `gh`/keychain fallback exists; with none of the three sources set, push/pull quietly do nothing.
- **The project must be its OWN git root (the enclosing-repo trap).** In `full-repo` the repo root must be the project folder. Verify: `git -C <project> rev-parse --show-toplevel` should print *that* folder — **not climb into an enclosing parent repo** (e.g. a home-directory `~/.git`). If sync targets the wrong tree, hunt for a parent `.git` above the folder and remove its stray `origin`.
- **Windows / WSL — line endings.** dreamcontext does **not** normalize CRLF. On Windows, set `git config core.autocrlf false` (or commit a `.gitattributes` with `* text=lf`) in the project repo to avoid phantom whole-file conflicts on markdown/JSON. A mixed Windows⇄WSL checkout of the *same* folder is the highest-risk setup — pick one.
- **Node/npx must be on PATH for GUI-launched agents.** The background pull launches via the node binary directly (not a bare `dreamcontext`), so a minimal Finder/Explorer PATH is tolerated — but the CLI itself must be installed on each machine.
- **Credential helpers are bypassed by design**, so macOS Keychain / Windows Credential Manager / libsecret differences don't matter — auth is only the resolved token via askpass.
- **No symlinks involved.** Because the whole project syncs natively, `CLAUDE.md`/`.claude/` are plain files at the project root on every OS — no symlink layer, so Windows Developer-Mode / elevation is never required for cloud sync.

**Per-OS quick matrix**

| | macOS | Linux | Windows / WSL |
|---|---|---|---|
| Token | `config github-token "$(gh auth token)"` | same | same (in WSL use the WSL `gh`; native Windows: `GITHUB_TOKEN` or dashboard login) |
| Line endings | fine | fine | **set `core.autocrlf false`** |
| Git root check | `rev-parse --show-toplevel` | same | same |
| Keychain/helper | bypassed | bypassed | bypassed |
| `CLAUDE.md` / `.claude/` | plain files (sync natively) | native | native (no symlinks, no Developer Mode needed) |
| Token scope | `repo` / Contents:write | same | same (an Issues-only fine-grained token won't push) |

**Operating rule — sleep before you leave a machine.** `sleep done` pushes the consolidated state, so the next machine pulls clean. Skipping it is the main way two machines end up changing the same place.

## Onboarding a second machine (same user) — checklist

**On Windows, read the Cross-OS section first** — the token syntax (step 2) and `core.autocrlf` (step 5) differ.

1. `git clone <project-url>` — the whole project (code + `.claude/` + `_dream_context/`).
2. `dreamcontext config github-token "$(gh auth token)"` — the per-machine token (Windows: `config github-token <token>` or `GITHUB_TOKEN`; scope must include Contents:write).
3. `dreamcontext brain status` — confirm mode `full-repo`, remote, cloud-sync ON, right git root.
4. `dreamcontext brain sync --pull-only` — take the latest, verify a clean pull.
5. On Windows: `git config core.autocrlf false` first.

## When sync is "silently failing" (troubleshooting)

Failures are swallowed by design (they never fail sleep or block a session). When a user says *"my teammate isn't seeing my changes"* / *"the other machine is stale,"* run this, in order:

1. **`dreamcontext brain status`** — is cloud sync ON (and *why* — explicit vs derived)? Right `mode` and `remote`? A stuck lock, an old open merge, held files? It prints all of them; `dreamcontext doctor` gives the fix for each.
2. **Token present?** Check `state/.secrets.json` (or global / `GITHUB_TOKEN`). No token = silent no-op — the most common cause. Set it and retry.
3. **`dreamcontext brain scrub`** — a scrub-gate BLOCK is the #1 *silent* blocker; it stops the push before anything leaves. Fix the flagged secret/absolute-path and re-sync.
4. **`dreamcontext brain sync --push-only`** (foreground) — forces the error to the surface instead of the background swallowing it.
5. **Detached HEAD** → `detached-head` refusal. Check out a branch.
6. **Wrong git root** → the enclosing-repo trap above (`rev-parse --show-toplevel`).
7. **A stuck lock** → `brain sync` takes a dead or over-time lock by itself; only one held by an old version of the app needs a restart of the app. The sync's own log is `state/.brain-merge/sync-run.log` (every step, timeout and recovery).
8. **`already-awaiting-agent` / `code-conflict`** → a merge an older version left open less than 12 hours ago may be in somebody's hands. Finish it with `/dream-sync`, or let the next sync after 12 hours do it.

## `brain` command surface

`status`, `enable`, `disable`, `scrub`, `sync`, `held list|show|settle` (the sleep agent's). (`sync` flags: `--pull-only`, `--push-only`, `--strict`, `--continue`, `--resume`; the last two only for a merge an older version left open.) `brain enable` turns cloud sync ON (whole-project `full-repo` sync — needs a GitHub `origin`); `brain disable` reverts to `in-tree`. Merge internals live in the `/dream-sync` skill and `skill-sync/references/merge-rules.md`; full feature status in `knowledge/features/brain-repo-sync.md`.

## Detail behind the SKILL.md summaries

SKILL.md keeps one line per capability and one home per rule. This is the fuller text those lines summarize, kept here so nothing an agent needs is lost.

### Capability summary and routing

- **✅ Team brain sync (whole project)**: **Yes — a team OR one person across machines can share ONE brain.** Cloud sync pushes the WHOLE project (code + `.claude/` + `_dream_context/`) to its GitHub `origin` on the current branch (`full-repo`); when off it's `in-tree` (commit-only). `sleep done` auto fetch→merge→commit→pushes it, and the desktop app does the same for a project a day past its last full sync; what two people changed at the same place is joined by the next sleep. Different from federation (read-only cross-project recall) and cloud task sync (tasks only). Each machine needs its own token.
- **Team collaboration / shared brain / second machine** — when the user wants to **use one brain with other people or on another computer** ("share the brain", "collaborate on tasks/knowledge together", "sync my project to GitHub", "set it up on my other machine"), that's **whole-project cloud sync**: `dreamcontext brain enable` (turn it on — needs a GitHub `origin`) / `brain status`, auto-synced at `sleep done`; the next sleep joins what two people changed at the same place. **Guide them into it — don't say "unsupported".** Two modes (`full-repo` when on / `in-tree` when off), per-machine token, and cross-OS setup → [brain-sync.md](references/brain-sync.md).
