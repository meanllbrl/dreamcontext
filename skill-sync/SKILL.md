---
name: dream-sync
description: >-
  Sync the team brain on demand, and finish a team merge an older dreamcontext left open. Load on
  `/dream-sync`, "sync the brain", or when `dreamcontext brain sync` answers `already-awaiting-agent`.
user-invocable: true
alwaysApply: false
tags: [sync, brain-repo, git, merge, collaboration, dreamcontext]
---

# /dream-sync — sync the brain now

Since 2026-12-23 no sync leaves work for this skill: notes two people changed are merged by the sync
itself, and any other file is **held** until the next sleep joins both versions. So this is short.

## Step 1 — sync

Run `dreamcontext brain sync`. Then, by its answer:

| Answer | What to do |
|---|---|
| `pushed`, `pulled`, `noop` | Done. It may say how many files are held: the next sleep joins them. Do not settle them here, do not ask anybody, never discard them. |
| `locked` | Another sync is at work; it names the holder. Try again in a minute. Never delete the lock. |
| `blocked-scrub` | A file looks like it holds a secret. Fix that file, run it again. |
| `user-merge-in-progress` | The user has their own `git merge` open. Tell them; never finish it for them. |
| `already-awaiting-agent`, `code-conflict` | A version before 2026-12-23 left a merge open less than 12 hours ago: Step 2. |

`dreamcontext brain status` shows the whole state at any time; `dreamcontext doctor` the fix for each
problem.

## Step 2 — only for a merge an older version left open

Leaving it is fine: the next sync after it is 12 hours old takes it back (what a person wrote in it is
set aside first) and makes the merge again by itself. To finish it now:

1. `dreamcontext brain sync --resume` when `brain status` says a handoff is pending and no merge is
   open: it is a normal sync, and that is all.
2. With an open merge, read `_dream_context/state/.brain-merge/report.json`. For each `deferred`
   entry read the three snapshots it names (`basePath`, `oursPath`, `theirsPath`), write one text
   that carries both people's points into the real file at `path`, and `git add` it. Never pick one
   side, never leave a marker, never edit the report or its snapshots.
3. A `codeConflicts` entry: join it only when the two changes plainly stand side by side; else leave
   the merge to the 12-hour rule, which holds the file for the next sleep.
4. `dreamcontext brain sync --continue`: it checks for secrets again, commits and pushes.

`references/merge-rules.md` holds every rule of the merge; open the part you need.
